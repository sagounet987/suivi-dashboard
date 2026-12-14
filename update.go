package main

// Mise à jour automatique depuis GitHub.
// Seul le PROGRAMME est téléchargé (SuiviEntreprises.zip de la dernière « Release ») :
// les données, dans %LOCALAPPDATA%\SuiviEntreprises, ne sont jamais envoyées ni modifiées.

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const depotGitHub = "sagounet987/suivi-dashboard"

type release struct {
	Version string // sans le « v »
	Page    string
	Zip     string
}

var (
	majMu      sync.Mutex
	majCache   *release
	majQuand   time.Time
	majEnCours bool
)

var webClient = &http.Client{Timeout: 60 * time.Second}

func derniereVersion(force bool) (*release, error) {
	majMu.Lock()
	defer majMu.Unlock()
	if !force && majCache != nil && time.Since(majQuand) < 30*time.Minute {
		return majCache, nil
	}
	apiURL := "https://api.github.com/repos/" + depotGitHub + "/releases/latest"
	if v := os.Getenv("SUIVI_MAJ_API"); v != "" { // pour les tests uniquement
		apiURL = v
	}
	req, _ := http.NewRequest("GET", apiURL, nil)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "suivi-entreprises/"+Version)
	res, err := webClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode == 404 {
		return nil, errors.New("aucune version publiée")
	}
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("GitHub a répondu %d", res.StatusCode)
	}
	var j struct {
		Tag    string `json:"tag_name"`
		URL    string `json:"html_url"`
		Assets []struct {
			Name string `json:"name"`
			URL  string `json:"browser_download_url"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(res.Body).Decode(&j); err != nil {
		return nil, err
	}
	r := &release{Version: strings.TrimPrefix(j.Tag, "v"), Page: j.URL}
	for _, a := range j.Assets {
		if strings.EqualFold(a.Name, "SuiviEntreprises.zip") {
			r.Zip = a.URL
		}
	}
	majCache, majQuand = r, time.Now()
	return r, nil
}

// plusRecente("1.2.0", "1.10.0") == true
func plusRecente(actuelle, autre string) bool {
	a, b := strings.Split(actuelle, "."), strings.Split(autre, ".")
	for i := 0; i < 3; i++ {
		x, y := 0, 0
		if i < len(a) {
			x, _ = strconv.Atoi(a[i])
		}
		if i < len(b) {
			y, _ = strconv.Atoi(b[i])
		}
		if y != x {
			return y > x
		}
	}
	return false
}

// GET /api/maj : y a-t-il une nouvelle version ?  POST /api/maj : l'installer et redémarrer.
func apiMaj(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rel, err := derniereVersion(r.URL.Query().Get("force") == "1")
		if err != nil {
			writeJSON(w, map[string]any{"actuelle": Version, "erreur": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"actuelle": Version, "derniere": rel.Version, "dispo": plusRecente(Version, rel.Version) && rel.Zip != "", "page": rel.Page})
	case http.MethodPost:
		majMu.Lock()
		if majEnCours {
			majMu.Unlock()
			fail(w, 409, errors.New("mise à jour déjà en cours"))
			return
		}
		majEnCours = true
		majMu.Unlock()
		exe, err := installerMaj()
		if err != nil {
			majMu.Lock()
			majEnCours = false
			majMu.Unlock()
			fail(w, 500, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
		go func() {
			time.Sleep(700 * time.Millisecond)
			fmt.Println("  ⬆️  Mise à jour installée : redémarrage…")
			// la nouvelle version attend que le port se libère, on peut la lancer avant de quitter
			cmd := exec.Command(exe, append([]string{"-apres-maj"}, argsSansApresMaj()...)...)
			cmd.Stdout, cmd.Stderr, cmd.Stdin = os.Stdout, os.Stderr, os.Stdin
			if err := cmd.Start(); err != nil {
				// échec : on remet l'ancienne version et on continue comme avant
				fmt.Println("  ✗ La nouvelle version ne démarre pas, retour à la version", Version, ":", err)
				os.Remove(exe)
				os.Rename(exe+".old", exe)
				majMu.Lock()
				majEnCours = false
				majMu.Unlock()
				return
			}
			db.Close()
			os.Exit(0)
		}()
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func argsSansApresMaj() []string {
	out := []string{}
	for _, a := range os.Args[1:] {
		if a != "-apres-maj" && a != "--apres-maj" {
			out = append(out, a)
		}
	}
	return out
}

// Télécharge le zip, remplace SuiviEntreprises.exe (l'ancien est renommé en .old)
// et met à jour les scripts posés à côté. Renvoie le chemin du nouveau programme.
func installerMaj() (string, error) {
	rel, err := derniereVersion(true)
	if err != nil {
		return "", err
	}
	if rel.Zip == "" || !plusRecente(Version, rel.Version) {
		return "", errors.New("pas de nouvelle version")
	}
	req, _ := http.NewRequest("GET", rel.Zip, nil)
	req.Header.Set("User-Agent", "suivi-entreprises/"+Version)
	res, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", fmt.Errorf("téléchargement refusé (%d)", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 150<<20))
	if err != nil {
		return "", err
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("fichier de mise à jour illisible : %w", err)
	}
	fichiers := map[string][]byte{}
	for _, f := range zr.File {
		nom := filepath.Base(f.Name)
		switch strings.ToLower(nom) {
		case "suivientreprises.exe", "import-acte.ps1", "lancer-import.bat", "lisez-moi.txt":
			rc, err := f.Open()
			if err != nil {
				return "", err
			}
			b, err := io.ReadAll(io.LimitReader(rc, 150<<20))
			rc.Close()
			if err != nil {
				return "", err
			}
			fichiers[strings.ToLower(nom)] = b
		}
	}
	nouveau := fichiers["suivientreprises.exe"]
	if len(nouveau) < 1<<20 || !bytes.HasPrefix(nouveau, []byte("MZ")) {
		return "", errors.New("le programme téléchargé n'est pas valide")
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if p, err := filepath.EvalSymlinks(exe); err == nil {
		exe = p
	}
	dir := filepath.Dir(exe)
	ancien := exe + ".old"
	os.Remove(ancien)
	if err := os.Rename(exe, ancien); err != nil {
		return "", fmt.Errorf("impossible de remplacer le programme : %w", err)
	}
	if err := os.WriteFile(exe, nouveau, 0o755); err != nil {
		os.Rename(ancien, exe) // on remet l'ancienne version
		return "", fmt.Errorf("impossible d'écrire la nouvelle version : %w", err)
	}
	noms := map[string]string{"import-acte.ps1": "import-acte.ps1", "lancer-import.bat": "lancer-import.bat", "lisez-moi.txt": "LISEZ-MOI.txt"}
	for k, nom := range noms {
		if b, ok := fichiers[k]; ok {
			os.WriteFile(filepath.Join(dir, nom), b, 0o644)
		}
	}
	return exe, nil
}

// Supprime l'ancienne version laissée par une mise à jour.
func cleanupOldExe() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	for i := 0; i < 10; i++ {
		if err := os.Remove(exe + ".old"); err == nil || errors.Is(err, os.ErrNotExist) {
			return
		}
		time.Sleep(2 * time.Second)
	}
}
