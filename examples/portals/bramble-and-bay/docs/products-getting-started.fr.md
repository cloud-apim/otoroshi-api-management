# Démarrer

Le catalogue de Bramble & Bay, ce sont **340 fermes et artisans**, et tout ce qu'ils cultivent,
cuisent et pressent. Cette API vous donne tout, avec le stock de chacun de nos douze entrepôts.

## 1. Obtenir une clé

Souscrivez au plan **Sandbox** depuis l'onglet *Plans* : la clé est à vous tout de suite, avec
5 000 appels par jour pour construire et tester.

## 2. Appeler le catalogue

```bash
curl http://bramble-products.oto.tools:8080/v2/products?season=winter \
  -H "Authorization: Bearer $BRAMBLE_KEY"
```

## 3. Montrer ce qui est en stock

`GET /stock/{hub}` donne les quantités d'un entrepôt. Sur **Growth** et **Partner**, elles sont
rafraîchies chaque minute : affichez *plus que quelques-uns* en toute confiance.

> Les produits hors saison restent listés, avec `available: 0` — l'endroit idéal pour un *prévenez-moi*.
