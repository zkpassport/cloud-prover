# Standard zonal GKE cluster: a small on-demand system pool for GKE system
# workloads, an on-demand prover node and spot pools for prover bursts.
resource "google_container_cluster" "this" {
  name     = var.cluster_name
  location = var.zone
  project  = var.project_id

  # We manage node pools explicitly below, so drop the default one.
  remove_default_node_pool = true
  initial_node_count       = 1

  release_channel {
    channel = "REGULAR"
  }

  workload_identity_config {
    workload_pool = "${var.project_id}.svc.id.goog"
  }

  # Gateway API (gke-l7-* GatewayClasses) so the Gateway/HTTPRoute in
  # deploy/k8s/base can attach the Certificate Manager certmap that serves both
  # cloud-prover.zkpassport.id and cloud-prover.testnet.aztec.network.
  gateway_api_config {
    channel = "CHANNEL_STANDARD"
  }

  # Monitoring is via Cloud Logging (structured proof logs) + the log-based
  # metric in monitoring.tf — no Prometheus scraping needed.

  deletion_protection = true

  depends_on = [google_project_service.container, google_project_service.compute]
}

# Small, on-demand pool for GKE system workloads (kube-dns, metrics, GMP).
# Keeps the control-plane-adjacent pods stable even when spot nodes are reclaimed.
resource "google_container_node_pool" "system" {
  name       = "system"
  cluster    = google_container_cluster.this.id
  node_count = 1

  node_config {
    machine_type = var.system_machine_type
    disk_size_gb = 50
    disk_type    = "pd-balanced"

    oauth_scopes = ["https://www.googleapis.com/auth/cloud-platform"]

    labels = { pool = "system" }
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }
}

# On-demand node that always runs a prover, so a proof in flight is never lost to a
# reclaimed spot node while traffic fits one node.
resource "google_container_node_pool" "prover_base" {
  name       = "prover-base"
  cluster    = google_container_cluster.this.id
  node_count = 1

  node_config {
    machine_type = var.prover_machine_type
    disk_size_gb = 100
    disk_type    = var.prover_disk_type

    oauth_scopes = ["https://www.googleapis.com/auth/cloud-platform"]

    labels = { pool = "prover" }

    taint {
      key    = "dedicated"
      value  = "prover"
      effect = "NO_SCHEDULE"
    }
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }
}

# Spot pools for bursts beyond the on-demand node, each of a machine family of its own: the
# project's CPU quota counts per family, and one family's quota fits a single 16 vCPU node.
# Tainted so ONLY prover pods land on these (more expensive, evictable) nodes.
resource "google_container_node_pool" "prover_spot" {
  name    = "prover-spot"
  cluster = google_container_cluster.this.id

  autoscaling {
    min_node_count = var.prover_min_nodes
    max_node_count = var.prover_max_nodes
  }

  node_config {
    machine_type = var.prover_spot_machine_type
    spot         = true
    disk_size_gb = 100
    disk_type    = "pd-balanced"

    oauth_scopes = ["https://www.googleapis.com/auth/cloud-platform"]

    labels = { pool = "prover" }

    taint {
      key    = "dedicated"
      value  = "prover"
      effect = "NO_SCHEDULE"
    }
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }
}

resource "google_container_node_pool" "prover_spot_c4" {
  name    = "prover-spot-c4"
  cluster = google_container_cluster.this.id

  autoscaling {
    min_node_count = var.prover_min_nodes
    max_node_count = var.prover_max_nodes
  }

  node_config {
    machine_type = var.prover_spot_c4_machine_type
    spot         = true
    disk_size_gb = 100
    disk_type    = var.prover_disk_type

    oauth_scopes = ["https://www.googleapis.com/auth/cloud-platform"]

    labels = { pool = "prover" }

    taint {
      key    = "dedicated"
      value  = "prover"
      effect = "NO_SCHEDULE"
    }
  }

  management {
    auto_repair  = true
    auto_upgrade = true
  }
}
