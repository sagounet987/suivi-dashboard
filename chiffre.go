package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

/*
---------------- Chiffrement des dossiers salariés ----------------
Les dossiers (nom, DN, visites…) sont chiffrés dans la base (AES-256-GCM).
La clé est tirée au hasard sur ce PC, puis rangée dans cle.bin, elle-même protégée par la
session Windows de l'utilisateur (DPAPI) : copier suivi.db ou le dossier ailleurs ne suffit
pas à lire les dossiers. La « clé de secours », affichée à l'utilisateur, permet de les
relire sur un autre PC ou après une réinstallation de Windows.
*/

var (
	cleMu      sync.Mutex
	cleEnCours []byte

	errCleAbsente = errors.New("clé des dossiers illisible sur ce PC : saisissez la clé de secours")
	errCleFausse  = errors.New("cette clé de secours ne correspond pas aux dossiers")
)

const temoin = "suivi-dossiers"

func fichierCle() string { return filepath.Join(dataDir, "cle.bin") }

// cle renvoie la clé des dossiers ; elle est créée au premier usage, tant qu'aucun dossier n'existe.
func cle() ([]byte, error) {
	cleMu.Lock()
	defer cleMu.Unlock()
	if cleEnCours != nil {
		return cleEnCours, nil
	}
	if b, err := os.ReadFile(fichierCle()); err == nil {
		if k, err := deproteger(b); err == nil && len(k) == 32 && verifierTemoin(k) == nil {
			cleEnCours = k
			return k, nil
		}
		return nil, errCleAbsente
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM coffre`).Scan(&n); err != nil {
		return nil, err
	}
	if n > 0 { // des dossiers existent déjà, chiffrés avec une clé qui n'est plus là
		return nil, errCleAbsente
	}
	k := make([]byte, 32)
	if _, err := rand.Read(k); err != nil {
		return nil, err
	}
	if err := garderCle(k); err != nil {
		return nil, err
	}
	log.Println("Clé des dossiers créée")
	return k, nil
}

// garderCle écrit la clé protégée sur le disque, puis le témoin qui permettra de la reconnaître.
func garderCle(k []byte) error {
	b, err := proteger(k)
	if err != nil {
		return err
	}
	tmp := fichierCle() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, fichierCle()); err != nil {
		return err
	}
	t, err := chiffrer(k, temoin, []byte(temoin))
	if err != nil {
		return err
	}
	if _, err := db.Exec(`INSERT INTO coffre(id, temoin) VALUES(1, ?) ON CONFLICT(id) DO NOTHING`, t); err != nil {
		return err
	}
	cleEnCours = k
	return nil
}

func verifierTemoin(k []byte) error {
	var t []byte
	if err := db.QueryRow(`SELECT temoin FROM coffre WHERE id = 1`).Scan(&t); err != nil {
		return err
	}
	if b, err := dechiffrer(k, temoin, t); err != nil || string(b) != temoin {
		return errCleFausse
	}
	return nil
}

// Chiffrement : 12 octets tirés au hasard + texte chiffré. Le contexte (n° du dossier, partie)
// est vérifié à la lecture : on ne peut pas échanger deux dossiers dans la base.
func chiffrer(k []byte, contexte string, clair []byte) ([]byte, error) {
	g, err := gcm(k)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return g.Seal(nonce, nonce, clair, []byte(contexte)), nil
}

func dechiffrer(k []byte, contexte string, b []byte) ([]byte, error) {
	g, err := gcm(k)
	if err != nil {
		return nil, err
	}
	if len(b) < g.NonceSize() {
		return nil, errors.New("donnée chiffrée incomplète")
	}
	return g.Open(nil, b[:g.NonceSize()], b[g.NonceSize():], []byte(contexte))
}

func gcm(k []byte) (cipher.AEAD, error) {
	c, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(c)
}

/* Clé de secours : la clé écrite en lettres et chiffres (sans 0, 1, 8 ni 9), par groupes de 4,
   avec un contrôle de saisie. */

func cleSecours(k []byte) string {
	h := sha256.Sum256(k)
	t := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(append(append([]byte{}, k...), h[:3]...))
	var g []string
	for len(t) > 4 {
		g, t = append(g, t[:4]), t[4:]
	}
	return strings.Join(append(g, t), "-")
}

func lireCleSecours(t string) ([]byte, error) {
	t = strings.Map(func(r rune) rune {
		if (r >= 'A' && r <= 'Z') || (r >= '2' && r <= '7') {
			return r
		}
		return -1
	}, strings.ToUpper(t))
	b, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(t)
	if err != nil || len(b) != 35 {
		return nil, errors.New("clé de secours incomplète ou mal recopiée")
	}
	h := sha256.Sum256(b[:32])
	if string(h[:3]) != string(b[32:]) {
		return nil, errors.New("clé de secours mal recopiée")
	}
	return b[:32], nil
}

// restaurerCle : reprise des dossiers sur un autre PC, à partir de la clé de secours.
func restaurerCle(t string) error {
	k, err := lireCleSecours(t)
	if err != nil {
		return err
	}
	cleMu.Lock()
	defer cleMu.Unlock()
	if err := verifierTemoin(k); err != nil {
		return errCleFausse
	}
	return garderCle(k)
}
