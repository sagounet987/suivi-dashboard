# Suivi dashboard

Outil **local** de suivi des entreprises pour un médecin du travail : timeline par entreprise (mails, visites, CHST…), aménagements de poste à revérifier, ordonnance de prévention, actions réalisées par l'entreprise, rappels « À faire ».

**Aucune donnée n'est dans ce dépôt.** Le programme range les données sur le PC de l'utilisateur (`%LOCALAPPDATA%\SuiviEntreprises\suivi.db`). Il n'est accessible que depuis ce PC (127.0.0.1) et n'envoie rien sur internet.

## Télécharger le logiciel

👉 **[Dernière version : SuiviEntreprises.zip](https://github.com/sagounet987/suivi-dashboard/releases/latest/download/SuiviEntreprises.zip)**

Clic droit sur le zip > Extraire tout, puis double-clic sur `SuiviEntreprises.exe`.

Ensuite, plus besoin de revenir ici : au démarrage, le logiciel vérifie s'il existe une nouvelle version et propose **⬆️ Mise à jour** (programme seulement, les données ne bougent pas).

## Publier une nouvelle version

Envoyer une étiquette `vX.Y.Z` (par ex. `git tag v1.2.0 && git push origin v1.2.0`) : GitHub fabrique `SuiviEntreprises.zip` et le publie dans *Releases*.

## Contenu

| Fichier | Rôle |
|---|---|
| `main.go` | Petit serveur local + base SQLite (mails/PDF rangés dans la base), sauvegarde quotidienne |
| `web/index.html` | L'interface (aussi utilisable seule dans Chrome, en mode « dossier ») |
| `scripts/import-acte.ps1` | Lit la fenêtre « Acte médical » du logiciel médical et envoie la visite à l'outil |
| `scripts/lancer-import.bat` | Lance le script par double-clic / raccourci clavier |

## Compiler le programme Windows

```bash
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o SuiviEntreprises.exe .
```
