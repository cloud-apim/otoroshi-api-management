# The checkout, step by step

1. **Open a basket** — `POST /baskets` with the hub that serves your customer.
2. **Fill it** — `PUT /baskets/{id}/items`, one product at a time; the total follows.
3. **Pick a slot** — with the [Delivery slots](/apis/delivery-slots) API: hold one for ten minutes.
4. **Check out** — `POST /orders` with the basket and the slot.
5. **Follow it** — `GET /orders/{id}`: `placed`, `picked`, `on_its_way`, `delivered`.

Each order says the grams of CO₂ of its delivery (`carbon_g`): our vans are electric, the routes
are shared, and a slot marked `green` has a van already in the street.

> On **Sandbox**, orders are never delivered nor charged: they go through every status in two minutes.
