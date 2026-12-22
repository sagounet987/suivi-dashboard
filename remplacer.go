package main

// Double-clic sur une version plus récente alors qu'une ancienne est ouverte ou déjà installée :
// on propose de la remplacer, à l'endroit où elle se trouve (raccourcis et démarrage de Windows
// continuent de marcher). Sans cela, le nouveau programme rouvrait seulement l'ancienne fenêtre.

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

//go:embed scripts/import-acte.ps1
var scriptImport []byte

//go:embed scripts/lancer-import.bat
var scriptLancer []byte

//go:embed scripts/LISEZ-MOI.txt
var lisezMoi []byte

func appelLocal(methode, chemin string) (*http.Response, error) {
	req, _ := http.NewRequest(methode, fmt.Sprintf("http://127.0.0.1:%d%s", Port, chemin), nil)
	req.Header.Set("X-Suivi", "1")
	return (&http.Client{Timeout: 3 * time.Second}).Do(req)
}

// Version de Suivi entreprises déjà ouverte sur ce PC, "" s'il n'y en a pas.
func versionOuverte() string {
	res, err := appelLocal("GET", "/api/info")
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	var i struct{ App, Version string }
	if json.NewDecoder(res.Body).Decode(&i) != nil || i.App != "suivi-entreprises" {
		return ""
	}
	if i.Version == "" {
		return "0"
	}
	return i.Version
}

func dossierConfig() string {
	cfg, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(cfg, "SuiviEntreprises")
}

func monChemin() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if p, err := filepath.EvalSymlinks(exe); err == nil {
		exe = p
	}
	return exe
}

// Programme lancé la dernière fois : son emplacement, et sa version ("0" avant la 1.5.10, qui ne la notait pas).
func versionInstallee() (chemin, version string) {
	d := dossierConfig()
	b, err := os.ReadFile(filepath.Join(d, "appli.txt"))
	if err != nil {
		return "", ""
	}
	chemin = strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff"))
	if st, err := os.Stat(chemin); err != nil || st.IsDir() {
		return "", ""
	}
	version = "0"
	if v, err := os.ReadFile(filepath.Join(d, "appli-version.txt")); err == nil {
		version = strings.TrimSpace(string(v))
	}
	return chemin, version
}

// Remplace le programme et les scripts posés à côté. L'ancien programme est gardé en .old, puis
// supprimé par la nouvelle version une fois démarrée.
func poser(exe string, fichiers map[string][]byte) error {
	ancien := exe + ".old"
	os.Remove(ancien)
	if err := os.Rename(exe, ancien); err != nil {
		return fmt.Errorf("impossible de remplacer le programme : %w", err)
	}
	if err := os.WriteFile(exe, fichiers["suivientreprises.exe"], 0o755); err != nil {
		os.Remove(exe)
		os.Rename(ancien, exe) // on remet l'ancienne version
		return fmt.Errorf("impossible d'écrire la nouvelle version : %w", err)
	}
	for k, nom := range map[string]string{"import-acte.ps1": "import-acte.ps1", "lancer-import.bat": "lancer-import.bat", "lisez-moi.txt": "LISEZ-MOI.txt"} {
		if b, ok := fichiers[k]; ok {
			os.WriteFile(filepath.Join(filepath.Dir(exe), nom), b, 0o644)
		}
	}
	return nil
}

// Prend la place d'une version plus ancienne. fini : une autre instance a pris le relais, on s'arrête là.
func prendreLaPlace(ln net.Listener, appURL string) (_ net.Listener, fini bool) {
	ouverte := ""
	if ln == nil {
		if ouverte = versionOuverte(); ouverte == "" {
			return nil, false // port pris par un autre programme : main affiche l'erreur
		}
	}
	chemin, installee := versionInstallee()
	moi := monChemin()
	ailleurs := chemin != "" && !strings.EqualFold(filepath.Clean(chemin), filepath.Clean(moi))
	avant := ouverte
	if avant == "" && ailleurs {
		avant = installee
	}
	rouvrir := func() (net.Listener, bool) {
		if ln != nil {
			return ln, false
		}
		openBrowser(appURL)
		time.Sleep(1500 * time.Millisecond)
		return nil, true
	}
	if avant == "" || !plusRecente(avant, Version) {
		return rouvrir()
	}
	nom := "Une version plus ancienne"
	if avant != "0" {
		nom = "La version " + avant
	}
	if !demander(fmt.Sprintf("%s de Suivi entreprises est déjà sur ce PC.\n\nLa remplacer par la version %s ?\n\nVos données sont gardées. Fermez ensuite l'ancienne fenêtre si elle est restée ouverte.", nom, Version)) {
		return rouvrir()
	}
	if ln == nil {
		res, err := appelLocal("POST", "/api/quitter")
		if err == nil {
			res.Body.Close()
		}
		for i := 0; i < 60 && ln == nil; i++ {
			time.Sleep(250 * time.Millisecond)
			ln, _ = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", Port))
		}
		if ln == nil {
			messageErreur("L'ancienne version ne s'est pas fermée.\n\nPrès de l'horloge, clic droit sur le carnet jaune > Quitter, puis relancez ce programme.")
			return nil, true
		}
	}
	if !ailleurs {
		return ln, false
	}
	prog, err := os.ReadFile(moi)
	if err == nil {
		err = poser(chemin, map[string][]byte{"suivientreprises.exe": prog, "import-acte.ps1": scriptImport, "lancer-import.bat": scriptLancer, "lisez-moi.txt": lisezMoi})
	}
	if err == nil {
		ln.Close()
		if err = exec.Command(chemin, os.Args[1:]...).Start(); err == nil {
			return nil, true
		}
		os.Remove(chemin)
		os.Rename(chemin+".old", chemin)
		ln, _ = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", Port))
	}
	log.Println("Remplacement impossible, lancement depuis", moi, ":", err)
	return ln, false
}
