package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
)

/*
---------------- Dossiers des salariés ----------------
Une ligne par salarié, hors de la table « etat » : ni l'historique quotidien ni l'export
.json ne les contiennent. Deux parties chiffrées : la fiche (identité, entreprise, poste)
et les visites, lues seulement à l'ouverture du dossier.
*/

const tableDossiers = `
CREATE TABLE IF NOT EXISTS dossiers (id TEXT PRIMARY KEY, maj TEXT NOT NULL, fiche BLOB NOT NULL, visites BLOB);
CREATE TABLE IF NOT EXISTS coffre (id INTEGER PRIMARY KEY CHECK (id = 1), temoin BLOB NOT NULL);
`

var idDossier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

type dossier struct {
	ID      string          `json:"id"`
	Fiche   json.RawMessage `json:"fiche"`
	Visites json.RawMessage `json:"visites,omitempty"`
}

type executeur interface {
	Exec(string, ...any) (sql.Result, error)
}

func ecrireDossier(x executeur, k []byte, d dossier) error {
	if !idDossier.MatchString(d.ID) || len(d.Fiche) == 0 || !json.Valid(d.Fiche) {
		return errors.New("dossier invalide")
	}
	f, err := chiffrer(k, d.ID+"/fiche", d.Fiche)
	if err != nil {
		return err
	}
	if d.Visites == nil { // fiche seule : les visites déjà enregistrées ne bougent pas
		_, err = x.Exec(`INSERT INTO dossiers(id, maj, fiche) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET maj = excluded.maj, fiche = excluded.fiche`, d.ID, now(), f)
		return err
	}
	v, err := chiffrer(k, d.ID+"/visites", d.Visites)
	if err != nil {
		return err
	}
	_, err = x.Exec(`INSERT INTO dossiers(id, maj, fiche, visites) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET maj = excluded.maj, fiche = excluded.fiche, visites = excluded.visites`, d.ID, now(), f, v)
	return err
}

func echecCle(w http.ResponseWriter, err error) {
	if errors.Is(err, errCleAbsente) {
		fail(w, http.StatusLocked, err)
		return
	}
	fail(w, 500, err)
}

// GET /api/dossiers → les fiches, sans les visites ; POST [{id, fiche, visites?}…] → ajout ou mise à jour en une fois.
func apiDossiers(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var n int
		db.QueryRow(`SELECT COUNT(*) FROM dossiers`).Scan(&n)
		if n == 0 {
			writeJSON(w, []dossier{})
			return
		}
		k, err := cle()
		if err != nil {
			echecCle(w, err)
			return
		}
		rows, err := db.Query(`SELECT id, fiche FROM dossiers`)
		if err != nil {
			fail(w, 500, err)
			return
		}
		defer rows.Close()
		out := []dossier{}
		for rows.Next() {
			var id string
			var b []byte
			if err := rows.Scan(&id, &b); err != nil {
				fail(w, 500, err)
				return
			}
			f, err := dechiffrer(k, id+"/fiche", b)
			if err != nil {
				fail(w, 500, errors.New("un dossier est illisible (base abîmée ?)"))
				return
			}
			out = append(out, dossier{ID: id, Fiche: f})
		}
		if err := rows.Err(); err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, out)
	case http.MethodPost:
		var l []dossier
		if err := json.NewDecoder(io.LimitReader(r.Body, 50<<20)).Decode(&l); err != nil {
			fail(w, 400, errors.New("liste de dossiers illisible"))
			return
		}
		k, err := cle()
		if err != nil {
			echecCle(w, err)
			return
		}
		tx, err := db.Begin()
		if err != nil {
			fail(w, 500, err)
			return
		}
		defer tx.Rollback()
		for _, d := range l {
			if err := ecrireDossier(tx, k, d); err != nil {
				fail(w, 400, err)
				return
			}
		}
		if err := tx.Commit(); err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true, "n": len(l)})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// GET /api/dossiers/{id} → {id, fiche, visites} ; PUT {fiche, visites?} ; DELETE.
func apiDossier(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/dossiers/")
	if !idDossier.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodDelete {
		if _, err := db.Exec(`DELETE FROM dossiers WHERE id = ?`, id); err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
		return
	}
	switch r.Method {
	case http.MethodGet:
		var f, v []byte
		err := db.QueryRow(`SELECT fiche, visites FROM dossiers WHERE id = ?`, id).Scan(&f, &v)
		if errors.Is(err, sql.ErrNoRows) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			fail(w, 500, err)
			return
		}
		k, err := cle()
		if err != nil {
			echecCle(w, err)
			return
		}
		d := dossier{ID: id, Visites: json.RawMessage("[]")}
		if d.Fiche, err = dechiffrer(k, id+"/fiche", f); err == nil && v != nil {
			d.Visites, err = dechiffrer(k, id+"/visites", v)
		}
		if err != nil {
			fail(w, 500, errors.New("ce dossier est illisible (base abîmée ?)"))
			return
		}
		writeJSON(w, d)
	case http.MethodPut:
		var d dossier
		if err := json.NewDecoder(io.LimitReader(r.Body, 20<<20)).Decode(&d); err != nil {
			fail(w, 400, errors.New("dossier illisible"))
			return
		}
		d.ID = id
		k, err := cle()
		if err != nil {
			echecCle(w, err)
			return
		}
		if err := ecrireDossier(db, k, d); err != nil {
			fail(w, 400, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

// GET /api/cle → {existe, secours} ; PUT {secours} : reprise sur un autre PC.
func apiCle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		var n int
		db.QueryRow(`SELECT COUNT(*) FROM coffre`).Scan(&n)
		if n == 0 {
			writeJSON(w, map[string]any{"existe": false})
			return
		}
		k, err := cle()
		if err != nil {
			echecCle(w, err)
			return
		}
		writeJSON(w, map[string]any{"existe": true, "secours": cleSecours(k)})
	case http.MethodPut:
		var c struct{ Secours string }
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&c); err != nil {
			fail(w, 400, errors.New("clé illisible"))
			return
		}
		if err := restaurerCle(c.Secours); err != nil {
			fail(w, 400, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
