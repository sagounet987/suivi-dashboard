package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func serveurDeTest(t *testing.T) *httptest.Server {
	t.Helper()
	dataDir = t.TempDir()
	dbPath = filepath.Join(dataDir, "suivi.db")
	if err := openDB(); err != nil {
		t.Fatal(err)
	}
	// le serveur de test écoute sur un port au hasard : on rétablit l'hôte attendu par la protection
	h := routes()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Test-Hote") == "" {
			r.Host = "127.0.0.1:8642"
		}
		h.ServeHTTP(w, r)
	}))
	t.Cleanup(func() { srv.Close(); db.Close() })
	return srv
}

func appel(t *testing.T, srv *httptest.Server, methode, chemin, corps string, entetes map[string]string) (int, string, http.Header) {
	t.Helper()
	req, _ := http.NewRequest(methode, srv.URL+chemin, strings.NewReader(corps))
	req.Header.Set("X-Suivi", "1")
	for k, v := range entetes {
		if v == "" {
			req.Header.Del(k)
		} else {
			req.Header.Set(k, v)
		}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(b), res.Header
}

func TestProtection(t *testing.T) {
	srv := serveurDeTest(t)
	if c, _, _ := appel(t, srv, "GET", "/api/info", "", map[string]string{"X-Suivi": ""}); c != 403 {
		t.Errorf("sans en-tête X-Suivi : %d, attendu 403", c)
	}
	if c, _, _ := appel(t, srv, "GET", "/api/info", "", map[string]string{"X-Test-Hote": "1"}); c != 403 {
		t.Errorf("hôte inattendu : %d, attendu 403", c)
	}
	if c, _, _ := appel(t, srv, "GET", "/api/info", "", nil); c != 200 {
		t.Errorf("appel normal : %d, attendu 200", c)
	}
	if c, _, h := appel(t, srv, "GET", "/favicon.ico", "", nil); c != 200 || h.Get("Content-Type") != "image/x-icon" {
		t.Errorf("icône : %d %s", c, h.Get("Content-Type"))
	}
}

// Deux fenêtres ouvertes : la seconde, restée sur une ancienne révision, ne doit pas écraser la première.
func TestRevisionDesDonnees(t *testing.T) {
	srv := serveurDeTest(t)
	c, _, h := appel(t, srv, "GET", "/api/data", "", nil)
	if c != 204 || h.Get("X-Rev") != "0" {
		t.Fatalf("base vide : %d rev=%q", c, h.Get("X-Rev"))
	}
	if c, b, _ := appel(t, srv, "PUT", "/api/data", `{"a":1}`, map[string]string{"X-Rev": "0", "X-App": Version}); c != 200 || !strings.Contains(b, `"rev":1`) {
		t.Fatalf("premier enregistrement : %d %s", c, b)
	}
	if c, _, _ := appel(t, srv, "PUT", "/api/data", `{"a":2}`, map[string]string{"X-Rev": "0", "X-App": Version}); c != 409 {
		t.Errorf("fenêtre en retard : %d, attendu 409", c)
	}
	if c, _, _ := appel(t, srv, "PUT", "/api/data", `{"a":3}`, map[string]string{"X-Rev": "1", "X-App": Version}); c != 200 {
		t.Errorf("fenêtre à jour : %d, attendu 200", c)
	}
	c, b, h := appel(t, srv, "GET", "/api/data", "", nil)
	if c != 200 || b != `{"a":3}` || h.Get("X-Rev") != "2" {
		t.Errorf("relecture : %d %s rev=%s", c, b, h.Get("X-Rev"))
	}
	// fenêtre restée ouverte depuis une ancienne version : elle ne doit rien enregistrer
	if c, _, _ := appel(t, srv, "PUT", "/api/data", `{"a":9}`, map[string]string{"X-Rev": "2"}); c != http.StatusUpgradeRequired {
		t.Errorf("fenêtre d'une ancienne version : %d", c)
	}
	if c, _, _ := appel(t, srv, "PUT", "/api/data", `pas du json`, nil); c != 400 {
		t.Errorf("JSON invalide : %d, attendu 400", c)
	}
	// l'historique du jour contient la dernière version
	_, liste, _ := appel(t, srv, "GET", "/api/historique", "", nil)
	if !strings.Contains(liste, `"jour"`) {
		t.Fatalf("historique vide : %s", liste)
	}
	jour := liste[strings.Index(liste, `"jour":"`)+8:][:10]
	if c, b, _ := appel(t, srv, "GET", "/api/historique/"+jour, "", nil); c != 200 || b != `{"a":3}` {
		t.Errorf("historique du %s : %d %s", jour, c, b)
	}
}

func TestFichiers(t *testing.T) {
	srv := serveurDeTest(t)
	c, b, _ := appel(t, srv, "POST", "/api/files?nom=essai.pdf", "%PDF-contenu", map[string]string{"Content-Type": "application/pdf"})
	if c != 200 || !strings.Contains(b, `"nom":"essai.pdf"`) {
		t.Fatalf("dépôt : %d %s", c, b)
	}
	id := b[strings.Index(b, `"id":"`)+6:][:24]
	c, b, h := appel(t, srv, "GET", "/api/files/"+id, "", nil)
	if c != 200 || b != "%PDF-contenu" || !strings.HasPrefix(h.Get("Content-Disposition"), "attachment") {
		t.Errorf("lecture : %d %q %s", c, b, h.Get("Content-Disposition"))
	}
	appel(t, srv, "DELETE", "/api/files/"+id, "", nil)
	if c, _, _ := appel(t, srv, "GET", "/api/files/"+id, "", nil); c != 404 {
		t.Errorf("après suppression : %d, attendu 404", c)
	}
}

func TestYouTube(t *testing.T) {
	cas := map[string]string{
		"https://www.youtube.com/watch?v=dQw4w9WgXcQ":             "dQw4w9WgXcQ",
		"https://youtu.be/dQw4w9WgXcQ?t=42":                       "dQw4w9WgXcQ",
		"https://www.youtube.com/shorts/dQw4w9WgXcQ":              "dQw4w9WgXcQ",
		"https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ": "dQw4w9WgXcQ",
		"https://www.youtube.com/live/dQw4w9WgXcQ":                "dQw4w9WgXcQ",
		"https://example.org/watch?v=dQw4w9WgXcQ":                 "",
		"https://www.youtube.com/":                                "",
	}
	for u, attendu := range cas {
		if id := youtubeID(u); id != attendu {
			t.Errorf("%s → %q, attendu %q", u, id, attendu)
		}
	}
	if c, _, _ := appel(t, serveurDeTest(t), "GET", "/api/lien?u=file:///etc/passwd", "", nil); c != 400 {
		t.Errorf("lien non web : %d, attendu 400", c)
	}
}

func TestVersions(t *testing.T) {
	if !plusRecente("1.2.0", "1.10.0") || plusRecente("1.2.0", "1.2.0") || plusRecente("1.2.0", "1.1.9") {
		t.Error("comparaison des numéros de version")
	}
}

func TestTitreDuLien(t *testing.T) {
	pages := map[string]string{
		"/og":     `<html><head><title>Titre  simple</title><meta property="og:title" content="Titre &amp; partage"></head></html>`,
		"/simple": "<html><head><TITLE>\n  Guide de pr\xe9vention \n</TITLE></head></html>", // page en Latin-1
		"/rien":   `<html><body>sans titre</body></html>`,
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p, ok := pages[r.URL.Path]; ok {
			io.WriteString(w, p)
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	for chemin, attendu := range map[string]string{"/og": "Titre & partage", "/simple": "Guide de prévention", "/rien": ""} {
		if titre, _, err := titreDuLien(srv.URL + chemin); err != nil || titre != attendu {
			t.Errorf("%s → %q (%v), attendu %q", chemin, titre, err, attendu)
		}
	}
	if _, _, err := titreDuLien(srv.URL + "/absent"); err == nil {
		t.Error("page absente : une erreur était attendue")
	}
}
