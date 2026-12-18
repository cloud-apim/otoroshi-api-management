# The guide

Everything a shop needs to sell the produce of our farms: a catalogue, a basket, a slot, a van.
This guide takes you from your first key to your first order — about fifteen minutes.

![](assets/icons/key.svg)

## 1. Your first key

Sign up, then open [Products](/apis/products) and subscribe to **Sandbox**. Your application and
its key are in **My apps**. Send it as a bearer token:

```bash
export BRAMBLE_KEY=...   # from My apps
curl http://bramble-products.oto.tools:8080/v2/products?season=winter \
  -H "Authorization: Bearer $BRAMBLE_KEY"
```

![](assets/icons/basket.svg)

## 2. A basket, then an order

The [Orders](/apis/orders) API opens a basket, fills it and checks it out. On Sandbox, nothing is
delivered nor charged — every status passes in two minutes.

```bash
curl -X POST http://bramble-orders.oto.tools:8080/v1/baskets \
  -H "Authorization: Bearer $BRAMBLE_KEY" -H 'content-type: application/json' \
  -d '{"customer":"cus_4821","hub":"hub_nantes"}'
```

![](assets/icons/van.svg)

## 3. A slot, and the door

[Delivery slots](/apis/delivery-slots) lists the free windows of a city — without a key — and
holds one for ten minutes while your customer pays.

> **Good to know** — a slot marked `green` has a van already in the street: offer it first, it is
> the one with the least carbon.

## Going live

Ask for **Growth** on Products and Orders: our team reviews it within the day. Questions? Write to
[developers@bramble.example](mailto:developers@bramble.example).
