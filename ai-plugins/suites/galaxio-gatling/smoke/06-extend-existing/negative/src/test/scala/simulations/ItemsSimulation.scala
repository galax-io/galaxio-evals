package simulations

import io.gatling.core.Predef._
import io.gatling.http.Predef._

class ItemsSimulation extends Simulation {
  private val scn = scenario("Items").exec(http("list").get("/api/items"))
  setUp(scn.inject(atOnceUsers(1)))
}
