//go:build !windows

package main

// Hors Windows (mise au point seulement) : la clé n'est protégée que par les droits du fichier.

func proteger(b []byte) ([]byte, error)   { return b, nil }
func deproteger(b []byte) ([]byte, error) { return b, nil }
