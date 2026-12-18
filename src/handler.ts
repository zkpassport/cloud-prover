import { exec, execFile } from "child_process"
import { promisify } from "util"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { Request, Response } from "express"
// The bb 6 circuits are compiled with Noir 1.0.0, so Noir's own acvm_js executes them
import {
  executeCircuit as executeCircuitV6_0_0,
  compressWitness as compressWitnessV6_0_0,
} from "@noir-lang/acvm_js-1.0.0"
import { generateWitnessMap } from "./utils"
import { RegistryClient } from "@zkpassport/registry"
import { CircuitManifest, PackagedCircuit } from "@zkpassport/utils"

// Binary path per bb version. Override per-version via env vars for local dev.
// Defaults match the Dockerfile layout. To add a version (e.g. v7), add an entry
// here, an acvm_js import, and a branch in executeCircuit/compressWitness below.
const BB_VERSIONS: Record<string, string> = {
  "6.0.0": process.env.BB_BIN_V6_0_0 ?? "bb_v6.0.0",
}

// Noir's native executor per bb version, which solves a witness faster than acvm_js does
const NOIR_EXECUTE_VERSIONS: Record<string, string> = {
  "6.0.0": process.env.NOIR_EXECUTE_BIN_V1_0_0 ?? "noir-execute_v1.0.0",
}
// noir-execute requires an artifact's debug symbols: these are the symbols of no functions
const EMPTY_DEBUG_SYMBOLS = "q1ZKSU0qTY/PzEvLL1ayUoiOrQUA"

const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

// acvm_js reduces a value above the field modulus, which noir-execute rejects
const reduceToField = (_: string, value: unknown) =>
  typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)
    ? `0x${(BigInt(value) % FIELD_MODULUS).toString(16)}`
    : value

const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)
const writeFileAsync = promisify(fs.writeFile)

const executeCircuit = (bb_version: string) => {
  if (bb_version === "6.0.0") {
    return executeCircuitV6_0_0
  } else {
    throw new Error(`Unsupported bb version: ${bb_version}`)
  }
}

const compressWitness = (bb_version: string) => {
  if (bb_version === "6.0.0") {
    return compressWitnessV6_0_0
  } else {
    throw new Error(`Unsupported bb version: ${bb_version}`)
  }
}

/**
 *
 * @param circuitRoot - The root of the circuit registry
 * @param vkey - The vkey of the circuit (in base64)
 * @param circuitName - The name of the circuit
 * @returns The circuit as packaged in our circuit registry, or undefined if the circuit is not
 * valid (not part of the registry, or not one the cloud prover proves)
 */
async function getRegisteredCircuit(
  circuitRoot: string,
  vkey: string,
  circuitName: string,
): Promise<PackagedCircuit | undefined> {
  // Only outer, DSC signature verification and facematch circuits should be used in the cloud prover
  if (
    !circuitName.startsWith("outer") &&
    !circuitName.startsWith("facematch") &&
    !circuitName.startsWith("sig_check_dsc")
  ) {
    return undefined
  }

  const packagedCircuit = await fetchPackagedCircuit(circuitRoot, circuitName)
  return packagedCircuit.vkey == vkey ? packagedCircuit : undefined
}

const packagedCircuits = new Map<string, Promise<PackagedCircuit>>()

/**
 * Fetches a circuit from the registry. A circuit registry root fixes its circuits, so the circuits
 * of a given root are fetched once and kept
 */
function fetchPackagedCircuit(circuitRoot: string, circuitName: string): Promise<PackagedCircuit> {
  const key = `${circuitRoot}:${circuitName}`
  const cached = circuitRoot ? packagedCircuits.get(key) : undefined
  if (cached) {
    return cached
  }
  const client = new RegistryClient({
    chainId: 11155111,
  })
  const fetched = client
    .getCircuitManifest(circuitRoot)
    .then((manifest: CircuitManifest) =>
      client.getPackagedCircuit(circuitName, manifest, { validate: false }),
    )
  if (circuitRoot) {
    packagedCircuits.set(key, fetched)
    fetched.catch(() => packagedCircuits.delete(key))
  }
  return fetched
}

/**
 * Solves the witness with Noir's native executor into `witness.gz` in `dir`
 * @returns False if the bb version has no native executor or it failed, for acvm_js to solve it
 */
async function solveWitnessNatively(
  bbVersion: string,
  circuit: { abi: unknown; bytecode: string },
  inputs: unknown,
  dir: string,
): Promise<boolean> {
  const noirExecute = NOIR_EXECUTE_VERSIONS[bbVersion]
  if (!noirExecute) {
    return false
  }
  const artifactPath = path.join(dir, "artifact.json")
  const inputsPath = path.join(dir, "inputs.json")
  try {
    await writeFileAsync(
      artifactPath,
      JSON.stringify({
        noir_version: "",
        hash: "0",
        abi: circuit.abi,
        bytecode: circuit.bytecode,
        debug_symbols: EMPTY_DEBUG_SYMBOLS,
        file_map: {},
      }),
    )
    await writeFileAsync(inputsPath, JSON.stringify(inputs, reduceToField))
    await execFileAsync(noirExecute, [
      "execute",
      "--artifact-path",
      artifactPath,
      "--prover-file",
      inputsPath,
      "--output-dir",
      dir,
      "--witness-name",
      "witness",
    ])
    return true
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "native_witness_failed",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    )
    return false
  }
}

export async function handleRequest(req: Request, res: Response) {
  let tempDir: string | undefined
  let witnessGenMs: number | null = null
  let witnessSolver: string | null = null
  const reqStart = Date.now()
  try {
    if (!req.body) {
      return res.status(400).send({
        error: "Empty request",
      })
    }
    let {
      bb_version,
      witness,
      inputs,
      circuit,
      vkey,
      circuit_root,
      circuit_name,
      evm = false,
      disable_zk = false,
      stats = false,
      logging = false,
    } = req.body

    if (!bb_version) {
      return res.status(400).send({
        error: "Missing bb_version in request body",
        supportedVersions: Object.keys(BB_VERSIONS),
      })
    } else {
      bb_version = bb_version.toString()
      if (bb_version.startsWith("v")) {
        bb_version = bb_version.slice(1)
      }
    }
    if (!witness && !inputs) {
      return res.status(400).send({
        error: "Either witness or inputs field required",
      })
    }
    if (!vkey) {
      return res.status(400).send({
        error: "Missing vkey field in request body",
      })
    }
    const registeredCircuit = await getRegisteredCircuit(circuit_root, vkey, circuit_name)
    if (!registeredCircuit) {
      return res.status(400).send({
        error: "Unsupported circuit",
      })
    }
    circuit ??= registeredCircuit

    const mappedPath = BB_VERSIONS[bb_version as keyof typeof BB_VERSIONS]
    if (!mappedPath) {
      return res.status(400).send({
        error: `Unsupported bb version: ${bb_version}`,
        supportedVersions: Object.keys(BB_VERSIONS),
      })
    }
    const BB_BINARY_PATH = mappedPath
    if (!BB_BINARY_PATH) {
      return res.status(400).send({
        error:
          "bb binary path not set. Please provide bb_version in request body or set BB_BINARY_PATH environment variable",
        supportedVersions: Object.keys(BB_VERSIONS),
      })
    }
    if (bb_version !== registeredCircuit.bb_version) {
      return res.status(400).send({
        error: `bb_version ${bb_version} does not match ${circuit_name}'s bb version ${registeredCircuit.bb_version}`,
      })
    }

    // Create temporary directory
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "prover-"))
    const witnessPath = path.join(tempDir, "witness.gz")
    const circuitPath = path.join(tempDir, "circuit.json")
    const proofPath = path.join(tempDir, "proof")
    const publicInputPath = path.join(tempDir, "public_inputs")
    const vkeyPath = path.join(tempDir, "vkey")

    await writeFileAsync(circuitPath, JSON.stringify(circuit))
    await writeFileAsync(vkeyPath, Buffer.from(vkey, "base64"))
    // Use solved witness if provided
    if (witness) {
      // Write base64-decoded witness to file
      const witnessBuffer = Buffer.from(witness, "base64")
      await writeFileAsync(witnessPath, witnessBuffer)
    }
    // Otherwise generate witness from inputs
    else {
      const witnessGenStart = Date.now()
      const solvedNatively = await solveWitnessNatively(bb_version, circuit, inputs, tempDir)
      witnessSolver = solvedNatively ? "native" : "acvm_js"
      if (!solvedNatively) {
        // Generate witness map from the inputs and the circuit parameters (from the abi)
        const witnessMap = generateWitnessMap(inputs, circuit.abi.parameters)
        // Execute the circuit with the witness map
        const executionResult = await executeCircuit(bb_version)(
          Buffer.from(circuit.bytecode, "base64"),
          witnessMap,
          async (foreignCall) => {
            return []
          },
        )
        // Compress the witness
        const witnessBytes = await compressWitness(bb_version)(executionResult)
        // Write the witness to a file
        await writeFileAsync(witnessPath, witnessBytes)
      }
      witnessGenMs = Date.now() - witnessGenStart
    }

    // Execute bb prove command
    const timePrefix = stats ? "/bin/time -v " : ""
    const proveCommand = `${timePrefix}${BB_BINARY_PATH} prove --scheme ultra_honk --vk_path ${vkeyPath} ${
      evm ? " --oracle_hash keccak" : ""
    } -v -b ${circuitPath} -w ${witnessPath} -o ${tempDir} ${disable_zk ? "--disable_zk" : ""}`

    console.log(`Executing: ${proveCommand}`)
    const startTime = Date.now()
    const { stdout, stderr } = await execAsync(proveCommand, {
      cwd: tempDir,
    })
    const endTime = Date.now()
    const bbProveMs = endTime - startTime

    // bb's `-v` output carries the in-bb phase timings (CRS load, proving-key
    // construction, proving). Proof volume is low, so always surface it for
    // drill-down in Cloud Logging.
    if (stderr) console.log(`[bb_verbose] ${stderr}`)
    if (logging === true) console.log("stdout:", stdout)

    // Check if proof file was created
    if (!fs.existsSync(proofPath)) {
      throw new Error("Proof file was not created")
    }
    // Read the proof file and encode as base64
    const proofHex = fs.readFileSync(proofPath).toString("hex")
    const publicInputs = fs.readFileSync(publicInputPath).toString("hex")

    // Structured per-proof timing — becomes queryable jsonPayload.* fields in
    // Cloud Logging, and the basis for log-based metrics in Cloud Monitoring.
    console.log(
      JSON.stringify({
        event: "proof_generated",
        circuit_name,
        bb_version,
        evm,
        disable_zk,
        witness_source: witness ? "provided" : "generated",
        witness_solver: witnessSolver,
        witness_gen_ms: witnessGenMs,
        bb_prove_ms: bbProveMs,
        total_ms: Date.now() - reqStart,
      }),
    )

    return res.status(200).send({
      success: true,
      proof: proofHex,
      bbout: stderr || "",
      public_inputs: publicInputs,
    })
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "proof_failed",
        witness_gen_ms: witnessGenMs,
        total_ms: Date.now() - reqStart,
        error: error instanceof Error ? error.message : "Unknown error",
      }),
    )
    return res.status(500).send({
      error: "Failed to execute bb prove",
      details: error instanceof Error ? error.message : "Unknown error",
    })
  } finally {
    // Clean up temporary directory
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }
}
