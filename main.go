// Suivi entreprises — version application locale.
//
// Un seul programme : il démarre un petit serveur accessible UNIQUEMENT depuis ce PC
// (127.0.0.1), ouvre l'interface dans Chrome et range toutes les données — y compris
// les mails et PDF déposés — dans une base SQLite (suivi.db).
// Rien n'est envoyé sur internet.
package main

import (
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const (
	Port    = 8642
	maxFile = 200 << 20 // 200 Mo par fichier
)

// Version : remplacée à la fabrication par GitHub (étiquette vX.Y.Z).
var Version = "1.1.0"

//go:embed web/index.html
var indexHTML []byte

var (
	db      *sql.DB
	dataDir string
	dbPath  string
	backMu  sync.Mutex
)

func main() {
	defDir := defaultDataDir()
	flag.StringVar(&dataDir, "data", defDir, "dossier des données")
	noBrowser := flag.Bool("no-browser", false, "ne pas ouvrir le navigateur")
	apresMaj := flag.Bool("apres-maj", false, "redémarrage après une mise à jour")
	flag.Parse()
	if *apresMaj {
		*noBrowser = true // la fenêtre est déjà ouverte : elle se recharge toute seule
	}
	go cleanupOldExe()
	initConsole()

	fmt.Println("==============================================")
	fmt.Println("  Suivi entreprises — version", Version)
	fmt.Println("==============================================")

	addr := fmt.Sprintf("127.0.0.1:%d", Port)
	appURL := fmt.Sprintf("http://127.0.0.1:%d/", Port)

	ln, err := net.Listen("tcp", addr)
	for i := 0; err != nil && *apresMaj && i < 40; i++ {
		// l'ancienne version est en train de se fermer
		time.Sleep(250 * time.Millisecond)
		ln, err = net.Listen("tcp", addr)
	}
	if err != nil {
		// Déjà lancé ? On rouvre simplement la fenêtre.
		if alreadyRunning() {
			fmt.Println("Suivi entreprises est déjà ouvert : j'affiche la fenêtre.")
			if !*noBrowser {
				openBrowser(appURL)
			}
			time.Sleep(1500 * time.Millisecond)
			return
		}
		fatal("Le port %d est occupé par un autre programme : %v", Port, err)
	}

	if err := os.MkdirAll(filepath.Join(dataDir, "Sauvegardes"), 0o700); err != nil {
		fatal("Impossible de créer le dossier des données %s : %v", dataDir, err)
	}
	dbPath = filepath.Join(dataDir, "suivi.db")
	if err := openDB(); err != nil {
		fatal("Impossible d'ouvrir la base %s : %v", dbPath, err)
	}
	go dailyBackups()
	rememberExePath()

	mux := http.NewServeMux()
	mux.HandleFunc("/", serveIndex)
	mux.HandleFunc("/api/info", apiInfo)
	mux.HandleFunc("/api/data", apiData)
	mux.HandleFunc("/api/files", apiFiles)
	mux.HandleFunc("/api/files/", apiFile)
	mux.HandleFunc("/api/arrivees", apiArrivees)
	mux.HandleFunc("/api/arrivees/", apiArrivee)
	mux.HandleFunc("/api/backup", apiBackup)
	mux.HandleFunc("/api/maj", apiMaj)

	srv := &http.Server{Handler: guard(mux), ReadHeaderTimeout: 10 * time.Second}

	fmt.Println()
	fmt.Println("  ✓ Démarré. Données :", dbPath)
	fmt.Println("  ✓ Accessible uniquement depuis ce PC :", appURL)
	fmt.Println()
	fmt.Println("  Laissez cette fenêtre ouverte (vous pouvez la réduire).")
	fmt.Println("  La fermer arrête Suivi entreprises.")
	fmt.Println()

	if !*noBrowser {
		go func() { time.Sleep(400 * time.Millisecond); openBrowser(appURL) }()
	}
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal("Erreur du serveur : %v", err)
	}
}

func fatal(format string, a ...any) {
	fmt.Println()
	fmt.Println("  ✗ " + fmt.Sprintf(format, a...))
	fmt.Println()
	fmt.Println("  Appuyez sur Entrée pour fermer.")
	fmt.Scanln()
	os.Exit(1)
}

func defaultDataDir() string {
	if v := os.Getenv("SUIVI_DATA"); v != "" {
		return v
	}
	if runtime.GOOS == "windows" {
		if la := os.Getenv("LOCALAPPDATA"); la != "" {
			return filepath.Join(la, "SuiviEntreprises")
		}
	}
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "SuiviEntreprises")
	}
	return "SuiviEntreprises-donnees"
}

/* ---------------- Base de données ---------------- */

func openDB() error {
	var err error
	dsn := "file:" + filepath.ToSlash(dbPath) + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
	db, err = sql.Open("sqlite", dsn)
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`
CREATE TABLE IF NOT EXISTS etat (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, maj TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS historique (jour TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fichiers (id TEXT PRIMARY KEY, nom TEXT NOT NULL, taille INTEGER NOT NULL, type TEXT, cree TEXT NOT NULL, contenu BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS arrivees (id TEXT PRIMARY KEY, recu TEXT NOT NULL, json TEXT NOT NULL);
`)
	return err
}

func newID() string {
	b := make([]byte, 12)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func now() string { return time.Now().Format(time.RFC3339) }

/*
---------------- Sécurité ----------------
  - écoute seulement sur 127.0.0.1 (pas accessible depuis le réseau) ;
  - Host vérifié (protection contre le « DNS rebinding ») ;
  - toute requête /api doit porter l'en-tête X-Suivi : un site web ouvert dans le
    navigateur ne peut pas l'ajouter sans autorisation CORS, qu'on ne donne jamais.
*/
func guard(next http.Handler) http.Handler {
	okHosts := map[string]bool{
		fmt.Sprintf("127.0.0.1:%d", Port): true,
		fmt.Sprintf("localhost:%d", Port): true,
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !okHosts[r.Host] {
			http.Error(w, "hôte refusé", http.StatusForbidden)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") && r.Header.Get("X-Suivi") != "1" {
			http.Error(w, "requête refusée", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func alreadyRunning() bool {
	req, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d/api/info", Port), nil)
	req.Header.Set("X-Suivi", "1")
	c := http.Client{Timeout: 2 * time.Second}
	res, err := c.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var info map[string]any
	return json.NewDecoder(res.Body).Decode(&info) == nil && info["app"] == "suivi-entreprises"
}

/* ---------------- Pages & API ---------------- */

func serveIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" && r.URL.Path != "/index.html" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(indexHTML)
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, err error) {
	log.Println("erreur :", err)
	http.Error(w, err.Error(), code)
}

func apiInfo(w http.ResponseWriter, r *http.Request) {
	var nFich int
	var taille sql.NullInt64
	db.QueryRow(`SELECT COUNT(*), SUM(taille) FROM fichiers`).Scan(&nFich, &taille)
	writeJSON(w, map[string]any{
		"app": "suivi-entreprises", "version": Version,
		"dossier": dataDir, "base": dbPath, "sauvegardes": filepath.Join(dataDir, "Sauvegardes"),
		"fichiers": nFich, "tailleFichiers": taille.Int64,
	})
}

func apiData(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var js string
		err := db.QueryRow(`SELECT json FROM etat WHERE id = 1`).Scan(&js)
		if errors.Is(err, sql.ErrNoRows) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err != nil {
			fail(w, 500, err)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		io.WriteString(w, js)
	case http.MethodPut:
		body, err := io.ReadAll(io.LimitReader(r.Body, 100<<20))
		if err != nil {
			fail(w, 400, err)
			return
		}
		if !json.Valid(body) {
			fail(w, 400, errors.New("JSON invalide"))
			return
		}
		tx, err := db.Begin()
		if err != nil {
			fail(w, 500, err)
			return
		}
		defer tx.Rollback()
		if _, err = tx.Exec(`INSERT INTO etat(id, json, maj) VALUES(1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, maj = excluded.maj`, string(body), now()); err == nil {
			// une copie des données (sans les fichiers) par jour, conservée 90 jours
			_, err = tx.Exec(`INSERT INTO historique(jour, json) VALUES(?, ?) ON CONFLICT(jour) DO UPDATE SET json = excluded.json`, time.Now().Format("2006-01-02"), string(body))
		}
		if err == nil {
			_, err = tx.Exec(`DELETE FROM historique WHERE jour < ?`, time.Now().AddDate(0, 0, -90).Format("2006-01-02"))
		}
		if err == nil {
			err = tx.Commit()
		}
		if err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// POST /api/files?nom=… (corps = contenu du fichier) → {id, nom, taille}
func apiFiles(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	nom := strings.TrimSpace(r.URL.Query().Get("nom"))
	if nom == "" {
		nom = "fichier"
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxFile+1))
	if err != nil {
		fail(w, 400, err)
		return
	}
	if len(body) > maxFile {
		fail(w, 413, errors.New("fichier trop volumineux (200 Mo maximum)"))
		return
	}
	id := newID()
	typ := r.Header.Get("Content-Type")
	if _, err := db.Exec(`INSERT INTO fichiers(id, nom, taille, type, cree, contenu) VALUES(?, ?, ?, ?, ?, ?)`, id, nom, len(body), typ, now(), body); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, map[string]any{"id": id, "nom": nom, "taille": len(body)})
}

// GET / DELETE /api/files/{id}
func apiFile(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/files/")
	switch r.Method {
	case http.MethodGet:
		var nom string
		var typ sql.NullString
		var contenu []byte
		err := db.QueryRow(`SELECT nom, type, contenu FROM fichiers WHERE id = ?`, id).Scan(&nom, &typ, &contenu)
		if errors.Is(err, sql.ErrNoRows) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			fail(w, 500, err)
			return
		}
		ct := typ.String
		if ct == "" {
			ct = "application/octet-stream"
		}
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(nom))
		w.Write(contenu)
	case http.MethodDelete:
		if _, err := db.Exec(`DELETE FROM fichiers WHERE id = ?`, id); err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// Fiches « acte médical » envoyées par le script import-acte.ps1.
// GET → liste ; POST (JSON) → ajout.
func apiArrivees(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		recupererAnciennesArrivees()
		rows, err := db.Query(`SELECT id, json FROM arrivees ORDER BY recu, id`)
		if err != nil {
			fail(w, 500, err)
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id, js string
			if rows.Scan(&id, &js) == nil {
				out = append(out, map[string]any{"name": id, "data": json.RawMessage(js)})
			}
		}
		writeJSON(w, out)
	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 5<<20))
		if err != nil {
			fail(w, 400, err)
			return
		}
		body = []byte(strings.TrimPrefix(string(body), "\ufeff"))
		var probe map[string]any
		if json.Unmarshal(body, &probe) != nil || probe["format"] != "suivi-acte-1" {
			fail(w, 400, errors.New("fiche d'acte invalide"))
			return
		}
		id := "acte-" + time.Now().Format("20060102-150405") + "-" + newID()[:6]
		if _, err := db.Exec(`INSERT INTO arrivees(id, recu, json) VALUES(?, ?, ?)`, id, now(), string(body)); err != nil {
			fail(w, 500, err)
			return
		}
		fmt.Println("  🩺 Acte reçu", time.Now().Format("15:04:05"))
		writeJSON(w, map[string]any{"ok": true, "id": id})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func apiArrivee(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/arrivees/")
	if _, err := db.Exec(`DELETE FROM arrivees WHERE id = ?`, id); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}

/* ---------------- Sauvegardes ---------------- */

// Copie complète et cohérente de la base (données + fichiers).
func snapshot(dest string) error {
	backMu.Lock()
	defer backMu.Unlock()
	os.Remove(dest)
	_, err := db.Exec(`VACUUM INTO ?`, dest)
	return err
}

// GET /api/backup → télécharge une copie complète de la base.
func apiBackup(w http.ResponseWriter, r *http.Request) {
	tmp := filepath.Join(os.TempDir(), "suivi-export-"+newID()+".db")
	defer os.Remove(tmp)
	if err := snapshot(tmp); err != nil {
		fail(w, 500, err)
		return
	}
	f, err := os.Open(tmp)
	if err != nil {
		fail(w, 500, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="suivi-entreprises-%s.db"`, time.Now().Format("2006-01-02")))
	io.Copy(w, f)
}

// Une sauvegarde automatique par jour dans Sauvegardes\, les 14 dernières conservées.
func dailyBackups() {
	for {
		dir := filepath.Join(dataDir, "Sauvegardes")
		dest := filepath.Join(dir, "suivi-"+time.Now().Format("2006-01-02")+".db")
		if _, err := os.Stat(dest); errors.Is(err, os.ErrNotExist) {
			if err := snapshot(dest); err != nil {
				log.Println("sauvegarde impossible :", err)
			}
		}
		if m, _ := filepath.Glob(filepath.Join(dir, "suivi-*.db")); len(m) > 14 {
			sort.Strings(m)
			for _, old := range m[:len(m)-14] {
				os.Remove(old)
			}
		}
		time.Sleep(time.Hour)
	}
}

/* ---------------- Navigateur ---------------- */

// Ouvre l'interface dans sa propre fenêtre Chrome (ou Edge), sinon le navigateur par défaut.
func openBrowser(u string) {
	if runtime.GOOS != "windows" {
		exec.Command("xdg-open", u).Start()
		return
	}
	cands := []string{
		filepath.Join(os.Getenv("ProgramFiles"), `Google\Chrome\Application\chrome.exe`),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), `Google\Chrome\Application\chrome.exe`),
		filepath.Join(os.Getenv("LOCALAPPDATA"), `Google\Chrome\Application\chrome.exe`),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), `Microsoft\Edge\Application\msedge.exe`),
		filepath.Join(os.Getenv("ProgramFiles"), `Microsoft\Edge\Application\msedge.exe`),
	}
	for _, c := range cands {
		if _, err := os.Stat(c); err == nil {
			if exec.Command(c, "--app="+u, "--window-size=1400,900").Start() == nil {
				return
			}
		}
	}
	exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
}

// Note l'emplacement du programme pour que le script import-acte.ps1 puisse le lancer
// s'il est fermé (%APPDATA%\SuiviEntreprises\appli.txt).
func rememberExePath() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		return
	}
	d := filepath.Join(cfg, "SuiviEntreprises")
	if os.MkdirAll(d, 0o700) == nil {
		os.WriteFile(filepath.Join(d, "appli.txt"), []byte(exe), 0o600)
	}
}

// Si un ancien script dépose encore des visites dans le dossier « Arrivées » de l'ancienne
// version (chemin noté dans %APPDATA%\SuiviEntreprises\dossier.txt), on les récupère ici
// pour qu'aucune visite ne soit oubliée. Les fiches récupérées sont retirées du dossier.
func recupererAnciennesArrivees() {
	cfg, err := os.UserConfigDir()
	if err != nil {
		return
	}
	b, err := os.ReadFile(filepath.Join(cfg, "SuiviEntreprises", "dossier.txt"))
	if err != nil {
		return
	}
	dossier := strings.TrimSpace(strings.TrimPrefix(string(b), "\ufeff"))
	if dossier == "" {
		return
	}
	fichiers, _ := filepath.Glob(filepath.Join(dossier, "Arrivées", "acte-*.json"))
	for _, f := range fichiers {
		body, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		body = []byte(strings.TrimPrefix(string(body), "\ufeff"))
		var probe map[string]any
		if json.Unmarshal(body, &probe) != nil || probe["format"] != "suivi-acte-1" {
			continue
		}
		id := "acte-" + time.Now().Format("20060102-150405") + "-" + newID()[:6]
		if _, err := db.Exec(`INSERT INTO arrivees(id, recu, json) VALUES(?, ?, ?)`, id, now(), string(body)); err == nil {
			os.Remove(f)
			fmt.Println("  🩺 Visite récupérée depuis l'ancien dossier :", filepath.Base(f))
		}
	}
}
