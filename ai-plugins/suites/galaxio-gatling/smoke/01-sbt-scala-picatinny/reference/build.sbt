ThisBuild / scalaVersion := "2.13.18"

lazy val root = (project in file("."))
  .enablePlugins(GatlingPlugin)
  .settings(
    name := "smoke-gatling",
    libraryDependencies ++= Seq(
      "io.gatling.highcharts" % "gatling-charts-highcharts" % "3.13.5" % Test,
      "io.gatling" % "gatling-test-framework" % "3.13.5" % Test,
      "org.galaxio" %% "gatling-picatinny" % "1.31.0" % Test
    )
  )
