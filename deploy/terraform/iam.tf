# The GitHub Actions deployer SA already has the Cloud Run / Artifact Registry /
# Cloud Build roles. To deploy to GKE it additionally needs to fetch cluster
# credentials and apply manifests.
resource "google_project_iam_member" "deployer_container_developer" {
  project = var.project_id
  role    = "roles/container.developer"
  member  = "serviceAccount:${var.deployer_sa_email}"
}

# What the deploy workflow needs to apply this stack. It can read IAM but not
# change it, so a change to the deployer's own roles is applied by hand.
resource "google_project_iam_member" "deployer_terraform" {
  for_each = toset([
    "roles/container.admin",
    "roles/compute.viewer",
    "roles/serviceusage.serviceUsageViewer",
    "roles/logging.configWriter",
    "roles/monitoring.dashboardEditor",
    "roles/iam.securityReviewer",
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${var.deployer_sa_email}"
}
