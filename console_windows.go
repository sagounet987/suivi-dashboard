//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

// Accents corrects dans la fenêtre noire (UTF-8) et titre de la fenêtre.
func initConsole() {
	k := syscall.NewLazyDLL("kernel32.dll")
	k.NewProc("SetConsoleOutputCP").Call(65001)
	if t, err := syscall.UTF16PtrFromString("Suivi entreprises (laisser ouverte)"); err == nil {
		k.NewProc("SetConsoleTitleW").Call(uintptr(unsafe.Pointer(t)))
	}
}
