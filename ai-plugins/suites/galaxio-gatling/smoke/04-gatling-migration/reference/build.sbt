ThisBuild / scalaVersion := "2.13.18"

val picatinnyVersion = "1.31.0"

lazy val root = (project in file("."))
  .enablePlugins(GatlingPlugin)
  .settings(
    libraryDependencies ++= Seq(
      "io.gatling.highcharts" % "gatling-charts-highcharts" % "3.13.5" % Test,
      "io.gatling" % "gatling-test-framework" % "3.13.5" % Test,
      "org.galaxio" %% "gatling-picatinny" % picatinnyVersion % Test
    )
  )
