# Enable the APIs this stack needs. (artifactregistry + cloudbuild are already
# enabled from the existing image-build pipeline.)
resource "google_project_service" "container" {
  project            = var.project_id
  service            = "container.googleapis.com"
  disable_on_destroy = false
}

# Compute Engine API — needed for the global static IP (and underpins GKE nodes).
resource "google_project_service" "compute" {
  project            = var.project_id
  service            = "compute.googleapis.com"
  disable_on_destroy = false
}

# Cloud Resource Manager API, which the deploy workflow's service account needs
# to read the project's IAM policy and enabled APIs.
resource "google_project_service" "cloudresourcemanager" {
  project            = var.project_id
  service            = "cloudresourcemanager.googleapis.com"
  disable_on_destroy = false
}

# Global static IP for the ingress load balancer, so the DNS A record is stable
# across redeploys. Referenced by the Ingress via the
# `kubernetes.io/ingress.global-static-ip-name` annotation.
resource "google_compute_global_address" "ingress" {
  name       = "${var.cluster_name}-ip"
  project    = var.project_id
  depends_on = [google_project_service.compute]
}
