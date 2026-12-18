# La commande, pas à pas

1. **Ouvrir un panier** — `POST /baskets` avec l'entrepôt qui sert votre client.
2. **Le remplir** — `PUT /baskets/{id}/items`, un produit à la fois ; le total suit.
3. **Choisir un créneau** — avec l'API [Delivery slots](/apis/delivery-slots) : réservé dix minutes.
4. **Commander** — `POST /orders` avec le panier et le créneau.
5. **Suivre** — `GET /orders/{id}` : `placed`, `picked`, `on_its_way`, `delivered`.

> En **Sandbox**, les commandes ne sont jamais livrées ni facturées : elles passent par tous les statuts en deux minutes.
