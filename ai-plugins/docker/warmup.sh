#!/usr/bin/env bash
# Warm sbt, Maven, and Gradle caches by scaffolding real galax-io/templates-gatling
# projects with `galaxio template init` and all optional plugins enabled.
set -euo pipefail

TEMPLATES_GATLING_REF="${TEMPLATES_GATLING_REF:-v0.16.10}"
TEMPLATES_REPO="${TEMPLATES_REPO:-galax-io/templates-gatling}"
work="$(mktemp -d /tmp/galaxio-warmup.XXXXXX)"

cleanup() {
  rm -rf -- "${work}"
}
trap cleanup EXIT

archive_url="https://github.com/${TEMPLATES_REPO}/archive/refs/tags/${TEMPLATES_GATLING_REF}.tar.gz"
templates_dir="${work}/templates-gatling"
registry_dir="${work}/registry"
values_file="${work}/warmup-values.yaml"

mkdir -p "${templates_dir}" "${registry_dir}"
curl --fail --silent --show-error --location \
  --retry 5 --retry-all-errors --retry-delay 2 \
  --connect-timeout 15 --max-time 300 \
  --proto '=https' --tlsv1.2 \
  "${archive_url}" | tar -xz -C "${templates_dir}" --strip-components=1

cat >"${registry_dir}/galaxio-registry.yaml" <<EOF
apiVersion: galaxio.io/v1
kind: TemplateRegistry
packs:
  - name: gatling
    source: local:${templates_dir}
EOF

# Leave all toolchain and dependency versions at templates-gatling defaults.
cat >"${values_file}" <<'EOF'
Name: warmup
NameWord: warmup
Package: org.galaxio.performance
PackagePath: org/galaxio/performance
BaseUrl: https://computer-database.gatling.io
BaseAuthUrl: https://computer-database.gatling.io/auth
WsBaseUrl: wss://computer-database.gatling.io/ws
ScenarioName: Warmup flow
KafkaPluginEnabled: "true"
JdbcPluginEnabled: "true"
AmqpPluginEnabled: "true"
StartupBannerEnabled: "false"
DiagnosticsEnabled: "false"
EOF

galaxio template configure --registry "local:${registry_dir}"

galaxio template init gatling/scala-sbt \
  --destination "${work}/scala-sbt" \
  --values "${values_file}"
(cd "${work}/scala-sbt" && sbt -batch update compile "Gatling / compile")

galaxio template init gatling/java-maven \
  --destination "${work}/java-maven" \
  --values "${values_file}"
(cd "${work}/java-maven" && ./mvnw -B -q dependency:go-offline test-compile gatling:help)

galaxio template init gatling/kotlin-gradle \
  --destination "${work}/kotlin-gradle" \
  --values "${values_file}"
(cd "${work}/kotlin-gradle" && ./gradlew --no-daemon gatlingClasses)

find "${HOME}/.sbt/" "${HOME}/.cache/" -name "*.lock" -type f -delete 2>/dev/null || true
find "${HOME}/.m2" -name "*.lastUpdated" -type f -delete 2>/dev/null || true
rm -rf "${HOME}/.gradle/daemon"
