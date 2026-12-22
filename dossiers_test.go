package main

import (
	"bytes"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func oublierCle() { cleMu.Lock(); cleEnCours = nil; cleMu.Unlock() }

func TestDossiersChiffres(t *testing.T) {
	oublierCle()
	srv := serveurDeTest(t)
	if c, b, _ := appel(t, srv, "GET", "/api/dossiers", "", nil); c != 200 || strings.TrimSpace(b) != "[]" {
		t.Fatalf("base vide : %d %s", c, b)
	}
	if c, b, _ := appel(t, srv, "GET", "/api/cle", "", nil); c != 200 || !strings.Contains(b, `"existe":false`) {
		t.Fatalf("pas de clé avant le premier dossier : %d %s", c, b)
	}
	if c, b, _ := appel(t, srv, "POST", "/api/dossiers", `[{"id":"a1","fiche":{"nom":"EXEMPLE Teva"}},{"id":"b2","fiche":{"nom":"MODELE Hina"}}]`, nil); c != 200 || !strings.Contains(b, `"n":2`) {
		t.Fatalf("import : %d %s", c, b)
	}
	if c, b, _ := appel(t, srv, "PUT", "/api/dossiers/a1", `{"fiche":{"nom":"EXEMPLE Teva","poste":"Maçon"},"visites":[{"d":"2026-12-21","tr":"trame"}]}`, nil); c != 200 {
		t.Fatalf("visite : %d %s", c, b)
	}
	// une mise à jour de la fiche seule (nouvel import) garde les visites
	appel(t, srv, "POST", "/api/dossiers", `[{"id":"a1","fiche":{"nom":"EXEMPLE Teva","contrat":"CDI"}}]`, nil)
	c, b, _ := appel(t, srv, "GET", "/api/dossiers/a1", "", nil)
	var d dossier
	if c != 200 || json.Unmarshal([]byte(b), &d) != nil || !strings.Contains(string(d.Fiche), "CDI") || !strings.Contains(string(d.Visites), "trame") {
		t.Fatalf("relecture : %d %s", c, b)
	}
	// un lot dont un élément est invalide n'enregistre rien
	if c, _, _ := appel(t, srv, "POST", "/api/dossiers", `[{"id":"c3","fiche":{"nom":"X"}},{"id":"../x","fiche":{}}]`, nil); c != 400 {
		t.Errorf("lot invalide : %d, attendu 400", c)
	}
	if c, _, _ := appel(t, srv, "GET", "/api/dossiers/c3", "", nil); c != 404 {
		t.Errorf("lot invalide enregistré en partie : %d", c)
	}
	// rien de lisible sur le disque, y compris dans le journal d'écriture et la sauvegarde
	copie := dataDir + "/copie.db"
	if err := snapshot(copie); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{dbPath, dbPath + "-wal", copie} {
		x, _ := os.ReadFile(f)
		for _, mot := range []string{"EXEMPLE", "MODELE", "trame", "Maçon"} {
			if bytes.Contains(x, []byte(mot)) {
				t.Errorf("« %s » lisible dans %s", mot, f)
			}
		}
	}
	appel(t, srv, "DELETE", "/api/dossiers/b2", "", nil)
	if c, _, _ := appel(t, srv, "GET", "/api/dossiers/b2", "", nil); c != 404 {
		t.Errorf("après suppression : %d, attendu 404", c)
	}
}

// Changement de PC : cle.bin illisible ou absente, la clé de secours rouvre les dossiers.
func TestCleDeSecours(t *testing.T) {
	oublierCle()
	srv := serveurDeTest(t)
	appel(t, srv, "POST", "/api/dossiers", `[{"id":"a1","fiche":{"nom":"EXEMPLE Teva"}}]`, nil)
	_, b, _ := appel(t, srv, "GET", "/api/cle", "", nil)
	var r struct{ Secours string }
	json.Unmarshal([]byte(b), &r)
	if len(r.Secours) < 60 {
		t.Fatalf("clé de secours : %q", r.Secours)
	}
	for _, perte := range []func(){func() { os.Remove(fichierCle()) }, func() { os.WriteFile(fichierCle(), bytes.Repeat([]byte{7}, 32), 0o600) }} {
		oublierCle()
		perte()
		if c, _, _ := appel(t, srv, "GET", "/api/dossiers", "", nil); c != 423 {
			t.Errorf("clé perdue : %d, attendu 423", c)
		}
		// surtout ne pas créer une nouvelle clé par-dessus
		if c, _, _ := appel(t, srv, "POST", "/api/dossiers", `[{"id":"z9","fiche":{"nom":"Y"}}]`, nil); c != 423 {
			t.Errorf("écriture sans clé : %d, attendu 423", c)
		}
		autre := cleSecours(bytes.Repeat([]byte{1}, 32))
		for _, faux := range []string{"AAAA-BBBB", autre, strings.Replace(r.Secours, r.Secours[:4], "ZZZZ", 1)} {
			if c, _, _ := appel(t, srv, "PUT", "/api/cle", `{"secours":"`+faux+`"}`, nil); c != 400 {
				t.Errorf("fausse clé acceptée : %d", c)
			}
		}
		saisie := strings.ToLower(strings.ReplaceAll(r.Secours, "-", " "))
		if c, b, _ := appel(t, srv, "PUT", "/api/cle", `{"secours":"`+saisie+`"}`, nil); c != 200 {
			t.Fatalf("vraie clé refusée : %d %s", c, b)
		}
		if c, b, _ := appel(t, srv, "GET", "/api/dossiers", "", nil); c != 200 || !strings.Contains(b, "EXEMPLE") {
			t.Errorf("dossiers non relus : %d %s", c, b)
		}
	}
}

// Les deux scripts de l'interface sont bien servis, et rien d'autre du dossier web.
func TestScripts(t *testing.T) {
	srv := serveurDeTest(t)
	for _, f := range []string{"/metiers.js", "/blocs.js", "/consult.js"} {
		if c, b, h := appel(t, srv, "GET", f, "", nil); c != 200 || len(b) < 10000 || !strings.HasPrefix(h.Get("Content-Type"), "text/javascript") {
			t.Errorf("%s : %d, %d octets, %s", f, c, len(b), h.Get("Content-Type"))
		}
	}
}
