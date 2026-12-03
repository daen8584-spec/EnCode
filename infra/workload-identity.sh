#!/usr/bin/env bash
# One-time setup so GitHub Actions can publish the Firestore rules without a stored key.
# Run it once in Google Cloud Shell (console.cloud.google.com, the >_ button), signed in as an owner
# of encoding-c67fb:  bash infra/workload-identity.sh
#
# It creates, if missing:
# - the workload identity pool "github" with the provider "encode", which accepts GitHub's sign-in
#   token only from the repository daen8584-spec/EnCode (by its numeric id, which survives renames),
#   from the branch main, and from the workflow .github/workflows/deploy.yml;
# - the service account "rules-deploy", allowed only to publish Firestore rules;
# - the binding that lets that provider act as that service account, and nothing else.
# Running it again changes nothing that is already in place.
set -euo pipefail

PROJECT_ID=encoding-c67fb
PROJECT_NUMBER=367974921915
REPO=daen8584-spec/EnCode
REPO_ID=1408039722          # gh api repos/daen8584-spec/EnCode --jq .id
POOL=github
PROVIDER=encode
ACCOUNT=rules-deploy
ACCOUNT_EMAIL="$ACCOUNT@$PROJECT_ID.iam.gserviceaccount.com"
PRINCIPALS="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/$REPO_ID"

gcloud config set project "$PROJECT_ID" >/dev/null
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com

if ! gcloud iam workload-identity-pools describe "$POOL" --location=global >/dev/null 2>&1; then
    gcloud iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions"
fi

# Only tokens from this repository, its main branch and the deploy workflow are accepted at all.
CONDITION="assertion.repository_id == '$REPO_ID' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref.startsWith('$REPO/.github/workflows/deploy.yml@')"
MAPPING="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref,attribute.workflow_ref=assertion.workflow_ref"
if gcloud iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL" >/dev/null 2>&1; then
    gcloud iam workload-identity-pools providers update-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
        --attribute-mapping="$MAPPING" --attribute-condition="$CONDITION"
else
    gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" --location=global --workload-identity-pool="$POOL" \
        --display-name="EnCode deploy" --issuer-uri="https://token.actions.githubusercontent.com" \
        --attribute-mapping="$MAPPING" --attribute-condition="$CONDITION"
fi

if ! gcloud iam service-accounts describe "$ACCOUNT_EMAIL" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$ACCOUNT" --display-name="Publishes Firestore rules from GitHub"
fi
for ROLE in roles/firebaserules.admin roles/serviceusage.serviceUsageConsumer; do
    gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$ACCOUNT_EMAIL" --role="$ROLE" --condition=None >/dev/null
done
gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT_EMAIL" --role=roles/iam.workloadIdentityUser --member="$PRINCIPALS" >/dev/null

echo
echo "Done. The deploy workflow uses:"
echo "  workload_identity_provider: projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/providers/$PROVIDER"
echo "  service_account:            $ACCOUNT_EMAIL"
echo "Service accounts with keys (the old one is the one whose key id matches private_key_id in the old secret):"
for EMAIL in $(gcloud iam service-accounts list --format='value(email)'); do
    gcloud iam service-accounts keys list --iam-account="$EMAIL" --managed-by=user --format="value(name.basename())" | sed "s#^#  $EMAIL  key #"
done
