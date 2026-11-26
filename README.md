# Registre Collecte

Application Windows de gestion de campagnes de collecte agricole (karité, soja, anacarde…) :
collecteurs, tranches d'achat, livraisons pesées, commissions, frais, dépenses, ventes,
pièces justificatives, journal des modifications, simulations d'achat et de vente.

- Données stockées sur le PC, dans `Documents\Registre Collecte` (base, sauvegardes quotidiennes, pièces, exports).
- Comptes avec rôles (administrateur, saisie, lecture seule), verrouillage automatique, codes de récupération.
- API locale (`http://127.0.0.1:47821/api/v1/`) et serveur MCP pour Claude.
- Mises à jour automatiques depuis les versions publiées ici.

## Publier une nouvelle version

1. Changer `version` dans `package.json` (par exemple `1.3.1`).
2. Créer l'étiquette `v1.3.1` et la pousser : GitHub construit l'installateur et le publie dans *Releases*.
3. Les applications installées le téléchargent toutes seules et proposent de redémarrer.
