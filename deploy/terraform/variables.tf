variable "project_id" {
  type    = string
  default = "zkpassport-cloud-prover"
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "zone" {
  type        = string
  default     = "us-central1-a"
  description = "Zonal cluster (single zone) to keep cost down."
}

variable "cluster_name" {
  type    = string
  default = "cloud-prover"
}

# --- Prover node pools (one on-demand node, spot for bursts) -------------

variable "prover_machine_type" {
  type        = string
  default     = "c4d-highcpu-16"
  description = "The on-demand prover node. 16 vCPU / 30 GB; ~10s per 4-subproof EVM outer proof."
}

variable "prover_disk_type" {
  type        = string
  default     = "hyperdisk-balanced"
  description = "Boot disk type of the C4D and C4 nodes, which take Hyperdisk only."
}

variable "prover_spot_c4_machine_type" {
  type        = string
  default     = "c4-highcpu-16"
  description = "First spot burst pool. 16 vCPU / 32 GB; ~12s per 4-subproof EVM outer proof."
}

variable "prover_spot_machine_type" {
  type        = string
  default     = "t2d-standard-16"
  description = "Second spot burst pool. 16 vCPU / 64 GB; ~14s per 4-subproof EVM outer proof."
}

variable "prover_min_nodes" {
  type        = number
  default     = 0
  description = "Spot nodes kept per burst pool when idle. The on-demand prover node is the warm capacity."
}

variable "prover_max_nodes" {
  type        = number
  default     = 1
  description = "Burst ceiling per spot pool. The quota of 24 CPUs per VM family fits one 16 vCPU node."
}

# --- System node pool (small, on-demand) ---------------------------------

variable "system_machine_type" {
  type        = string
  default     = "e2-medium"
  description = "Hosts GKE system pods (kube-dns etc.) so they don't churn on spot eviction."
}

# --- Deployer service account (already exists; created for the Cloud Run CI) ---

variable "deployer_sa_email" {
  type    = string
  default = "github-actions-deployer@zkpassport-cloud-prover.iam.gserviceaccount.com"
}
