# Getting started

The catalogue of Bramble & Bay is **340 farms and makers**, and everything they grow, bake and
press. This API gives you all of it, with what is in stock in each of our twelve hubs.

## 1. Get a key

Subscribe to **Sandbox** from the *Plans* tab: the key is yours at once, with 5,000 calls a day to
build and test.

## 2. Call the catalogue

```bash
curl http://bramble-products.oto.tools:8080/v2/products?season=winter \
  -H "Authorization: Bearer $BRAMBLE_KEY"
```

```json
{
  "items": [
    { "id": "prd_heritage-squash", "name": "Heritage squash", "season": ["autumn", "winter"],
      "farm": "farm_hollow-oak", "organic": true, "price": { "amount": 3.1, "currency": "EUR", "per": "kg" } }
  ],
  "next": "c_2f9a"
}
```

## 3. Show what is in stock

`GET /stock/{hub}` gives the quantities of a hub. On **Growth** and **Partner** they are refreshed
every minute: show *only a few left* with confidence.

> Products out of season are still listed, with `available: 0` — a good place for a *notify me*.
