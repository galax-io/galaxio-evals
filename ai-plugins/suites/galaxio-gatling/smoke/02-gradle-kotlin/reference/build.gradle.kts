plugins {
    id("io.gatling.gradle") version "3.13.5.4"
    kotlin("jvm") version "2.4.10"
}

repositories {
    mavenCentral()
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
}

gatling {
    gatlingVersion = "3.13.5"
}
