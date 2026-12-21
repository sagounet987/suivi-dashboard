package main

// Liens déposés dans les tâches : on va chercher le TITRE de la page (ou de la vidéo YouTube)
// pour l'afficher. Seule l'adresse du lien est interrogée ; aucune donnée du logiciel n'est envoyée.

import (
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	reTitre   = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reOgTitre = regexp.MustCompile(`(?is)<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']`)
	reYouTube = regexp.MustCompile(`(?i)^(?:https?://)?(?:www\.|m\.|music\.)?(?:youtu\.be/|youtube(?:-nocookie)?\.com/(?:watch\?(?:.*&)?v=|shorts/|embed/|live/))([\w-]{11})`)
)

func youtubeID(u string) string {
	if m := reYouTube.FindStringSubmatch(u); m != nil {
		return m[1]
	}
	return ""
}

func propre(t string) string {
	if !utf8.ValidString(t) { // page en Latin-1
		r := make([]rune, 0, len(t))
		for i := 0; i < len(t); i++ {
			r = append(r, rune(t[i]))
		}
		t = string(r)
	}
	t = strings.Join(strings.Fields(html.UnescapeString(t)), " ")
	if r := []rune(t); len(r) > 200 {
		t = string(r[:200]) + "…"
	}
	return t
}

func titreDuLien(u string) (titre, auteur string, err error) {
	c := &http.Client{Timeout: 8 * time.Second}
	lire := func(adresse string, max int64) ([]byte, error) {
		req, err := http.NewRequest("GET", adresse, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; suivi-entreprises)")
		req.Header.Set("Accept-Language", "fr,en;q=0.8")
		res, err := c.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return nil, errors.New(res.Status)
		}
		return io.ReadAll(io.LimitReader(res.Body, max))
	}
	if youtubeID(u) != "" {
		b, err := lire("https://www.youtube.com/oembed?format=json&url="+url.QueryEscape(u), 64<<10)
		if err != nil {
			return "", "", err
		}
		var j struct {
			Title  string `json:"title"`
			Author string `json:"author_name"`
		}
		if err := json.Unmarshal(b, &j); err != nil {
			return "", "", err
		}
		return propre(j.Title), propre(j.Author), nil
	}
	b, err := lire(u, 512<<10)
	if err != nil {
		return "", "", err
	}
	if m := reOgTitre.FindSubmatch(b); m != nil && len(m[1]) > 0 {
		return propre(string(m[1])), "", nil
	}
	if m := reTitre.FindSubmatch(b); m != nil {
		return propre(string(m[1])), "", nil
	}
	return "", "", nil
}

// GET /api/lien?u=https://… → {titre, auteur}
func apiLien(w http.ResponseWriter, r *http.Request) {
	u := strings.TrimSpace(r.URL.Query().Get("u"))
	pu, err := url.Parse(u)
	if r.Method != http.MethodGet || err != nil || (pu.Scheme != "http" && pu.Scheme != "https") || pu.Host == "" {
		http.Error(w, "lien non valide", http.StatusBadRequest)
		return
	}
	titre, auteur, err := titreDuLien(u)
	if err != nil {
		writeJSON(w, map[string]any{"titre": "", "erreur": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"titre": titre, "auteur": auteur})
}
