# Builds the public Galaxio eval sandbox image on top of galaxioteam/base-jdk
# with checksum-verified claude, agy, and galaxio-cli binaries and cache warmup
# via `galaxio template init` against galax-io/templates-gatling.
# On arm64 hosts build with: docker build --platform linux/amd64 ...
# because galaxioteam/base-jdk and gatling-*-builder images are published for linux/amd64.
ARG DOCKER_IMAGES_VERSION=v0.11.0
ARG JAVA_VERSION=21
ARG TEMPLATES_GATLING_REF=v0.16.10
ARG CLAUDE_SDK_VERSION=0.3.354
ARG CLAUDE_X64_INTEGRITY=sha512-Dv0LNd5ZGu7gWVYJfYfEvtZjcem+LZMc729cNMt3HazWuWOXDqkyTQ/j87IGvnTmf1CCe8P6T8AN1CRTREClcA==
ARG AGY_RELEASE=1.6.1-5833254750781440
ARG AGY_X64_SHA512=30b9f46b8d3574f6b264ea4599d98ef026e32b46e0bcb1605221d8e2796968adf7ab5e5fafefde73719bca5fc3cc481fdc2716061d0463c76961533e3ebcf2c0
ARG GALAXIO_CLI_VERSION=0.24.0
ARG GALAXIO_CLI_SHA256=36800eafbb3e7a7a284a20c733e73d4ffc594d17f079e17e6b7e93a416aad87e

FROM galaxioteam/gatling-sbt-builder:${JAVA_VERSION}-${DOCKER_IMAGES_VERSION} AS sbt-builder
FROM galaxioteam/gatling-maven-builder:${JAVA_VERSION}-${DOCKER_IMAGES_VERSION} AS maven-builder
FROM galaxioteam/gatling-gradle-builder:${JAVA_VERSION}-${DOCKER_IMAGES_VERSION} AS gradle-builder
FROM node:22-bookworm-slim AS node-runtime

FROM debian:bookworm-slim AS harness-fetch
SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

ARG CLAUDE_SDK_VERSION
ARG CLAUDE_X64_INTEGRITY
ARG AGY_RELEASE
ARG AGY_X64_SHA512
ARG GALAXIO_CLI_VERSION
ARG GALAXIO_CLI_SHA256

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssl \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /out \
    && curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
         --proto '=https' --tlsv1.2 \
         -o /tmp/claude.tgz \
         "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-${CLAUDE_SDK_VERSION}.tgz" \
    && test "sha512-$(openssl dgst -sha512 -binary /tmp/claude.tgz | base64 -w0)" = "${CLAUDE_X64_INTEGRITY}" \
    && tar -xzf /tmp/claude.tgz -C /tmp \
    && install -D -m 0755 /tmp/package/claude /out/claude \
    && curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
         --proto '=https' --tlsv1.2 \
         -o /tmp/agy.tgz \
         "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_RELEASE}/linux-x64/cli_linux_x64.tar.gz" \
    && echo "${AGY_X64_SHA512}  /tmp/agy.tgz" | sha512sum --check --strict --quiet \
    && tar -xzf /tmp/agy.tgz -C /tmp antigravity \
    && install -D -m 0755 /tmp/antigravity /out/agy \
    && curl --fail --silent --show-error --location --retry 5 --retry-all-errors \
         --proto '=https' --tlsv1.2 \
         -o /tmp/galaxio.tgz \
         "https://github.com/galax-io/galaxio-cli/releases/download/v${GALAXIO_CLI_VERSION}/galaxio_${GALAXIO_CLI_VERSION}_linux_amd64.tar.gz" \
    && echo "${GALAXIO_CLI_SHA256}  /tmp/galaxio.tgz" | sha256sum --check --strict --quiet \
    && tar -xzf /tmp/galaxio.tgz -C /tmp galaxio \
    && install -D -m 0755 /tmp/galaxio /out/galaxio \
    && rm -rf /tmp/claude.tgz /tmp/package /tmp/agy.tgz /tmp/antigravity /tmp/galaxio.tgz /tmp/galaxio

FROM galaxioteam/base-jdk:${JAVA_VERSION}-${DOCKER_IMAGES_VERSION}
SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

ARG TEMPLATES_GATLING_REF

USER root

RUN apt-get update \
    && apt-get install -y --no-install-recommends git libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=harness-fetch /out/claude /usr/local/bin/claude
COPY --from=harness-fetch /out/agy /usr/local/bin/agy
COPY --from=harness-fetch /out/galaxio /usr/local/bin/galaxio

COPY --from=sbt-builder /usr/share/sbt /usr/share/sbt
COPY --from=sbt-builder /usr/local/bin/sbt /usr/local/bin/sbt
COPY --from=sbt-builder /usr/local/libexec/sbt /usr/local/libexec/sbt
COPY --from=sbt-builder /usr/share/scala /usr/share/scala
COPY --from=maven-builder /usr/share/maven /usr/share/maven
COPY --from=gradle-builder /opt/gradle /opt/gradle
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node

COPY --from=sbt-builder --chown=65532:65532 /home/nonroot/.sbt/ /home/nonroot/.sbt/
COPY --from=sbt-builder --chown=65532:65532 /home/nonroot/.cache/ /home/nonroot/.cache/
COPY --from=maven-builder --chown=65532:65532 /home/nonroot/.m2/ /home/nonroot/.m2/
COPY --from=gradle-builder --chown=65532:65532 /home/nonroot/.gradle/ /home/nonroot/.gradle/

COPY mock-server.mjs /opt/mock-server.mjs
COPY --chmod=0755 --chown=65532:65532 warmup.sh /tmp/warmup.sh
RUN mkdir -p /workspace /home/nonroot/.gemini/antigravity-cli /home/nonroot/.agents \
    && chown -R 65532:65532 /workspace /home/nonroot/.gemini /home/nonroot/.agents

ENV HOME=/home/nonroot \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC \
    JAVA_HOME=/opt/java/openjdk \
    SCALA_HOME=/usr/share/scala \
    SBT_HOME=/home/nonroot/.sbt \
    COURSIER_CACHE=/home/nonroot/.cache/coursier/v1 \
    MAVEN_HOME=/usr/share/maven \
    MAVEN_CONFIG=/home/nonroot/.m2 \
    GRADLE_HOME=/opt/gradle \
    GRADLE_USER_HOME=/home/nonroot/.gradle \
    SBT_OPTS="-Dsbt.ci=true -Dfile.encoding=UTF-8 -Dsbt.boot.directory=/home/nonroot/.sbt/boot -Dsbt.global.base=/home/nonroot/.sbt -Dcoursier.cache=/home/nonroot/.cache/coursier/v1" \
    MAVEN_OPTS="-Djava.awt.headless=true -Dfile.encoding=UTF-8" \
    GRADLE_OPTS="-Djava.awt.headless=true -Dfile.encoding=UTF-8" \
    PATH="/opt/java/openjdk/bin:/usr/share/scala/bin:/usr/share/maven/bin:/opt/gradle/bin:/usr/local/bin:/usr/bin:/bin"

USER nonroot:nonroot

# Warm caches by scaffolding real templates-gatling projects (no `|| true`).
RUN TEMPLATES_GATLING_REF="${TEMPLATES_GATLING_REF}" /tmp/warmup.sh && rm -f /tmp/warmup.sh

# Verify all harness CLIs and JVM/Node tools work under nonroot.
RUN id \
    && claude --version \
    && HOME=/tmp agy --version \
    && git --version \
    && java -version \
    && scala -version \
    && sbt --script-version \
    && mvn --version \
    && gradle --version --no-daemon \
    && node --version \
    && galaxio version \
    && rm -rf /tmp/.gemini /tmp/hsperfdata_*

WORKDIR /workspace
