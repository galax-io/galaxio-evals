package simulations

import io.gatling.core.Predef._
import io.gatling.http.Predef._

class SmokeSimulation extends Simulation {
  private val httpProtocol = http.baseUrl("http://127.0.0.1:18080")
  private val scn = scenario("Smoke").exec(http("health").get("/health").check(status.is(200)))
  setUp(scn.inject(atOnceUsers(1))).protocols(httpProtocol)
}
