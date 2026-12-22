//go:build windows

package main

import (
	"os"
	"sync"
	"syscall"
	"unsafe"

	"fyne.io/systray"
	"golang.org/x/sys/windows/registry"
)

// Le programme n'a pas de fenêtre à lui : une icône dans la zone de notification
// (près de l'horloge) permet de rouvrir la fenêtre ou de quitter.

const (
	demarragePossible = true
	cleRun            = `Software\Microsoft\Windows\CurrentVersion\Run`
	nomRun            = "SuiviEntreprises"
)

var (
	quitterUneFois sync.Once
	menuDemarrage  *systray.MenuItem
)

func quitter() { quitterUneFois.Do(systray.Quit) }

// Affiche l'icône et son menu ; rend la main quand l'utilisateur quitte.
func interfaceSysteme(ouvrir func()) {
	systray.Run(func() {
		systray.SetIcon(iconeICO)
		systray.SetTooltip("Suivi entreprises")
		systray.SetOnTapped(func() { go ouvrir() })
		mOuvrir := systray.AddMenuItem("Ouvrir Suivi entreprises", "Afficher la fenêtre")
		menuDemarrage = systray.AddMenuItemCheckbox("Lancer au démarrage de Windows", "Démarre en arrière-plan à l'ouverture de la session", demarrageActif())
		systray.AddSeparator()
		mQuitter := systray.AddMenuItem("Quitter", "Arrêter Suivi entreprises")
		go func() {
			for {
				select {
				case <-mOuvrir.ClickedCh:
					ouvrir()
				case <-menuDemarrage.ClickedCh:
					reglerDemarrage(!demarrageActif())
				case <-mQuitter.ClickedCh:
					quitter()
					return
				}
			}
		}()
	}, nil)
}

// Question Oui / Non, au premier plan. SUIVI_REMPLACER=1 : répond oui sans demander (essais automatiques).
func demander(msg string) bool {
	if os.Getenv("SUIVI_REMPLACER") == "1" {
		return true
	}
	t, _ := syscall.UTF16PtrFromString("Suivi entreprises")
	m, _ := syscall.UTF16PtrFromString(msg)
	r, _, _ := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10024) // MB_YESNO | MB_ICONQUESTION | MB_SETFOREGROUND
	return r == 6                                                                                                                               // IDYES
}

func messageErreur(msg string) {
	t, _ := syscall.UTF16PtrFromString("Suivi entreprises")
	m, _ := syscall.UTF16PtrFromString(msg)
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10) // MB_ICONERROR
}

/* Lancement à l'ouverture de la session Windows (clé « Run » de l'utilisateur, sans droits administrateur). */

func demarrageActif() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, cleRun, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	v, _, err := k.GetStringValue(nomRun)
	return err == nil && v != ""
}

func reglerDemarrage(actif bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, cleRun, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if actif {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		err = k.SetStringValue(nomRun, `"`+exe+`" -no-browser`)
		if err != nil {
			return err
		}
	} else if err := k.DeleteValue(nomRun); err != nil && err != registry.ErrNotExist {
		return err
	}
	if menuDemarrage != nil {
		if actif {
			menuDemarrage.Check()
		} else {
			menuDemarrage.Uncheck()
		}
	}
	return nil
}
