# Le guide

Tout ce qu'il faut à une boutique pour vendre les produits de nos fermes : un catalogue, un panier,
un créneau, une camionnette. Ce guide vous mène de votre première clé à votre première commande —
environ quinze minutes.

![](assets/icons/key.svg)

## 1. Votre première clé

Inscrivez-vous, ouvrez [Products](/apis/products) et souscrivez au plan **Sandbox**. Votre
application et sa clé sont dans **Mes apps**. Envoyez-la comme jeton bearer :

```bash
export BRAMBLE_KEY=...   # depuis Mes apps
curl http://bramble-products.oto.tools:8080/v2/products?season=winter \
  -H "Authorization: Bearer $BRAMBLE_KEY"
```

![](assets/icons/basket.svg)

## 2. Un panier, puis une commande

L'API [Orders](/apis/orders) ouvre un panier, le remplit et passe la commande. En Sandbox, rien
n'est livré ni facturé — chaque statut passe en deux minutes.

![](assets/icons/van.svg)

## 3. Un créneau, et la porte

[Delivery slots](/apis/delivery-slots) liste les créneaux libres d'une ville — sans clé — et en
réserve un dix minutes pendant que votre client paie.

> **Bon à savoir** — un créneau marqué `green` a déjà une camionnette dans la rue : proposez-le en
> premier, c'est celui qui émet le moins.

## Passer en production

Demandez **Growth** sur Products et Orders : notre équipe répond dans la journée. Des questions ?
Écrivez à [developers@bramble.example](mailto:developers@bramble.example).
