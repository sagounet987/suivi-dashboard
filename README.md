# Suivi dashboard

Outil **local** de suivi des entreprises pour un médecin du travail : timeline par entreprise (mails, visites, CHST…), aménagements de poste à revérifier, ordonnance de prévention, actions réalisées par l'entreprise, et une **liste de tâches par projets** (façon « Things ») qui réunit les relances des entreprises et tout le reste.

**Aucune donnée n'est dans ce dépôt.** Le programme range les données sur le PC de l'utilisateur (`%LOCALAPPDATA%\SuiviEntreprises\suivi.db`). Il n'est accessible que depuis ce PC (127.0.0.1) et n'envoie aucune donnée sur internet.

Les seuls échanges avec internet : la vérification des mises à jour (GitHub) et, pour un lien déposé dans une tâche, la lecture du titre de la page et de la vignette de la vidéo YouTube.

## Tâches et projets

- **À faire** : les tâches du jour et de la semaine, mélangées aux relances et vérifications des entreprises.
- **Boîte de réception** : on note sans réfléchir, on range ensuite en glissant la tâche vers un projet.
- **Projets** (avec un émoticône) : « Page Facebook », « Formation », « Relances dossiers »…
- Dans une tâche : notes, étapes à cocher, date, échéance, répétition, **PDF / images / mails**, **liens** et **vidéos YouTube** (lecture dans le logiciel).
- On dépose un fichier ou un lien sur une tâche (il y est joint), sur un projet ou sur la page (une tâche est créée). Ctrl+V colle une capture d'écran ou un lien.
- Une tâche peut être rattachée à une entreprise : elle apparaît alors aussi sur sa page.

## Sans fenêtre noire

Le logiciel tourne en arrière-plan. Son icône 📒 est dans la zone de notification de Windows (près de l'horloge) : clic pour rouvrir la fenêtre, clic droit pour quitter ou pour le lancer à l'ouverture de Windows. Ses messages vont dans `%LOCALAPPDATA%\SuiviEntreprises\journal.txt`.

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
| `systeme_windows.go` | Icône dans la zone de notification, lancement à l'ouverture de Windows |
| `liens.go` | Titre des liens et des vidéos YouTube déposés dans les tâches |
| `update.go` | Mise à jour automatique depuis GitHub |
| `web/index.html` | L'interface (aussi utilisable seule dans Chrome, en mode « dossier ») |
| `web/icone.ico`, `rsrc_windows_amd64.syso` | L'icône du logiciel (refaite par `outils/icone.js` à partir d'un émoticône) |
| `scripts/import-acte.ps1` | Lit la fenêtre « Acte médical » du logiciel médical et envoie la visite à l'outil |
| `scripts/lancer-import.bat` | Lance le script par double-clic / raccourci clavier |

## Compiler le programme Windows

```bash
go test ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -H=windowsgui" -o SuiviEntreprises.exe .
```

`-H=windowsgui` : pas de fenêtre noire. Pour changer l'icône : `node outils/icone.js 🩺`, puis la commande indiquée en tête de `outils/icone.js`.
