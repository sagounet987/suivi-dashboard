# =====================================================================
#  IMPORT D'UN ACTE MÉDICAL vers « Suivi entreprises »
#  À lancer quand la fenêtre « Acte médical » est ouverte (raccourci Ctrl+Alt+S).
#
#  Ce script LIT seulement (il ne clique et ne modifie rien dans le logiciel).
#  Il lit : date, type de RDV, lieu, situation de travail, n° DN et nom/prénom du salarié,
#           employeur (code + nom), notes générales, et le tableau des postes
#           (par reconnaissance de texte Windows).
#  Il ne lit PAS : âge, sexe, ni les autres onglets.
#  Notes générales vides = début de visite : l'application s'ouvre sur la consultation.
#  Notes générales remplies = fin de visite : l'application propose l'import habituel.
#  Il envoie une fiche à l'application Suivi entreprises (sur ce PC uniquement).
#  Rien ne part sur internet.
# =====================================================================
$ErrorActionPreference = 'Stop'
Write-Host 'Import de l''acte en cours... (cette fenetre se ferme toute seule)'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
# Toutes les fenêtres de ce script s'ouvrent AU PREMIER PLAN (sinon elles peuvent se cacher derrière)
function Devant { $o = New-Object System.Windows.Forms.Form; $o.TopMost = $true; $o.ShowInTaskbar = $false; return $o }
$TITRE = 'Suivi entreprises : import de l''acte'
function Message($txt, $icone = 'Information') {
  [System.Windows.Forms.MessageBox]::Show((Devant), $txt, $TITRE, 'OK', $icone) | Out-Null
}
try {
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -AssemblyName System.Runtime.WindowsRuntime
if (-not ('SuiviW32' -as [type])) {
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class SuiviW32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, int msg, IntPtr w, StringBuilder l);
  public static string GetText(IntPtr h) {
    int n = (int)SendMessage(h, 0x000E, IntPtr.Zero, IntPtr.Zero);   // WM_GETTEXTLENGTH
    if (n <= 0) return "";
    StringBuilder sb = new StringBuilder(n + 1);
    SendMessage(h, 0x000D, new IntPtr(n + 1), sb);                    // WM_GETTEXT
    return sb.ToString();
  }
}
"@
}

# ---------------------------------------------------------------------
# 0. Où envoyer l'acte ?
#    - à l'application Suivi entreprises (SuiviEntreprises.exe), si elle est ouverte ou installée ;
#    - sinon (ancienne version en page HTML) : dans le dossier « Arrivées ».
# ---------------------------------------------------------------------
$API = 'http://127.0.0.1:8642/api'
function Client {
  $wc = New-Object System.Net.WebClient
  $wc.Proxy = $null; $wc.Encoding = [Text.Encoding]::UTF8
  $wc.Headers.Add('X-Suivi', '1')
  return $wc
}
function AppliOuverte { try { return ((Client).DownloadString("$API/info") -match 'suivi-entreprises') } catch { return $false } }

$confDir = Join-Path $env:APPDATA 'SuiviEntreprises'
if (-not (Test-Path $confDir)) { New-Item -ItemType Directory -Path $confDir | Out-Null }
$appliTxt = Join-Path $confDir 'appli.txt'      # écrit par SuiviEntreprises.exe à chaque démarrage
$confFile = Join-Path $confDir 'dossier.txt'    # ancienne version (page HTML + dossier)
$appli = AppliOuverte
$dossier = $null
if (-not $appli -and (Test-Path $appliTxt)) {
  # L'application est installée mais fermée : on la lance et on attend qu'elle réponde
  $exe = (Get-Content $appliTxt -Encoding UTF8 -Raw).Trim()
  if ($exe -and (Test-Path $exe)) {
    Write-Host 'Ouverture de Suivi entreprises...'
    Start-Process -FilePath $exe -WindowStyle Minimized
    for ($i = 0; $i -lt 30 -and -not $appli; $i++) { Start-Sleep -Milliseconds 500; $appli = AppliOuverte }
  }
}
if (-not $appli -and (Test-Path $appliTxt)) {
  # Le logiciel est installé : on n'envoie JAMAIS vers l'ancien dossier (la visite y serait oubliée)
  Message "Suivi entreprises ne répond pas.`n`nLancez SuiviEntreprises.exe, attendez que la fenêtre s'ouvre, puis recommencez." 'Warning'; return
}
if (-not $appli) {
  if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'suivi-entreprises.json'))) { $dossier = $PSScriptRoot }
  elseif (Test-Path $confFile) {
    $d = (Get-Content $confFile -Encoding UTF8 -Raw).Trim()
    if ($d -and (Test-Path $d)) { $dossier = $d }
  }
  if (-not $dossier) { Message "Suivi entreprises n'est pas ouvert.`n`nLancez SuiviEntreprises.exe, puis recommencez." 'Warning'; return }
}

# Raccourci clavier Ctrl+Alt+S (proposé une seule fois)
$flagRacc = Join-Path $confDir 'raccourci-propose.txt'
if (-not (Test-Path $flagRacc) -and $PSCommandPath) {
  Set-Content -Path $flagRacc -Value (Get-Date -Format 's')
  $r = [System.Windows.Forms.MessageBox]::Show((Devant), "Créer un raccourci sur le Bureau, avec la touche Ctrl+Alt+S pour lancer l'import depuis la fenêtre de l'acte ?`n`n(Répondez Non si vous l'avez déjà créé vous-même. Laissez ce script à son emplacement actuel : le raccourci pointe vers lui.)", $TITRE, 'YesNo', 'Question')
  if ($r -eq 'Yes') {
    $ws = New-Object -ComObject WScript.Shell
    $lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Importer l''acte (Suivi entreprises).lnk'))
    $lnk.TargetPath = (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')
    $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
    $lnk.Hotkey = 'CTRL+ALT+S'
    $lnk.WindowStyle = 7
    $lnk.IconLocation = (Join-Path $env:SystemRoot 'System32\imageres.dll') + ',76'
    $lnk.Save()
    Message "Raccourci créé sur le Bureau. Désormais : acte ouvert, appuyez sur Ctrl+Alt+S."
  }
}

# ---------------------------------------------------------------------
# 1. Trouver la fenêtre « Acte médical »
# ---------------------------------------------------------------------
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$tout = [System.Windows.Automation.Condition]::TrueCondition
$fenetre = $AE::RootElement.FindAll($TS::Children, $tout) |
  Where-Object { $_.Current.Name -like '*Acte m*' } | Select-Object -First 1
if (-not $fenetre) { Message "Aucune fenêtre « Acte médical » ouverte. Ouvrez l'acte, puis relancez." 'Warning'; return }
$tous = @($fenetre.FindAll($TS::Descendants, $tout))

function Cadre($nom) { $tous | Where-Object { $_.Current.ClassName -eq 'TGroupBox' -and $_.Current.Name -like $nom } | Select-Object -First 1 }
function Dans($cadre, $classe) {
  if (-not $cadre) { return @() }
  @($cadre.FindAll($TS::Descendants, $tout) | Where-Object { $_.Current.ClassName -eq $classe })
}
function Texte($el) {
  if (-not $el) { return '' }
  $t = ''
  try { $h = [IntPtr]$el.Current.NativeWindowHandle; if ($h -ne [IntPtr]::Zero) { $t = [SuiviW32]::GetText($h) } } catch { }
  if (-not $t) { $t = $el.Current.Name }
  if ($t) { return $t.Trim() } else { return '' }
}
function ParY($liste) { @($liste | Sort-Object { $_.Current.BoundingRectangle.Y }, { $_.Current.BoundingRectangle.X }) }

# ---------------------------------------------------------------------
# 2. Lire les champs utiles (et seulement eux)
# ---------------------------------------------------------------------
$cActe = Cadre 'Acte m?dical'
$cSal  = Cadre 'Salari?'
$cNotes = Cadre 'Notes g?n?rales'
if (-not $cActe -or -not $cSal) { Message "La fenêtre ne ressemble pas à celle attendue (cadres « Acte médical » / « Salarié » introuvables)." 'Warning'; return }

# Cadre « Acte médical » : date, type de RDV, lieu, situation de travail
$dateTxt = Texte ((Dans $cActe 'TcxDBDateEdit') | Select-Object -First 1)
$editsActe = ParY (Dans $cActe 'TDBEdit')
$typeRdv = if ($editsActe.Count -ge 1) { Texte $editsActe[0] } else { '' }
$lieu    = if ($editsActe.Count -ge 2) { Texte $editsActe[1] } else { '' }
$situation = Texte ((Dans $cActe 'TDBMemo') | Select-Object -First 1)
$dateIso = ''; $heure = ''
if ($dateTxt -match '(\d{1,2})/(\d{1,2})/(\d{4})') { $dateIso = '{0}-{1:00}-{2:00}' -f $Matches[3], [int]$Matches[2], [int]$Matches[1] }
if ($dateTxt -match '(\d{1,2}):(\d{2})') { $heure = '{0:00}:{1}' -f [int]$Matches[1], $Matches[2] }

# Cadre « Salarié » : la ligne « Employeur principal » (la plus basse : code + nom)
# et les champs « N° DN » et « Nom / Prénom ». L'âge et le sexe ne sont pas lus.
$editsSal = @(Dans $cSal 'TDBEdit')
$yMax = ($editsSal | ForEach-Object { $_.Current.BoundingRectangle.Y } | Measure-Object -Maximum).Maximum
$ligneEmp = @($editsSal | Where-Object { [Math]::Abs($_.Current.BoundingRectangle.Y - $yMax) -lt 6 } | Sort-Object { $_.Current.BoundingRectangle.X })
$empCode = ''; $empNom = ''
if ($ligneEmp.Count -ge 2) { $empCode = Texte $ligneEmp[0]; $empNom = Texte $ligneEmp[$ligneEmp.Count - 1] }
elseif ($ligneEmp.Count -eq 1) { $empNom = Texte $ligneEmp[0] }
# Colonne de gauche, de haut en bas : N° DN, Nom / Prénom, Nom de naissance, (code employeur)
$minX = ($editsSal | ForEach-Object { $_.Current.BoundingRectangle.X } | Measure-Object -Minimum).Minimum
$gauche = ParY ($editsSal | Where-Object { [Math]::Abs($_.Current.BoundingRectangle.X - $minX) -lt 6 -and [Math]::Abs($_.Current.BoundingRectangle.Y - $yMax) -ge 6 })
$salarie = ''; $dn = ''
if ($gauche.Count -ge 2) { $dn = (Texte $gauche[0]) -replace '\D', ''; $salarie = Texte $gauche[1] }

# Notes générales
$notes = Texte ((Dans $cNotes 'TDBMemo') | Select-Object -First 1)
$notesLues = [bool]$cNotes
$avert = @()
if (-not $cNotes) { $avert += "Notes générales non trouvées (affichez l'onglet « Détail de l'acte » avant de lancer l'import)." }

# ---------------------------------------------------------------------
# 3. Tableau « Poste(s) occupé(s) » : capture de cette zone seulement + OCR Windows
# ---------------------------------------------------------------------
$postes = @(); $posteActuel = ''
$grille = (Dans $cSal 'TCRDBGrid') | Select-Object -First 1
if ($grille) {
  try {
    $h = [IntPtr]$fenetre.Current.NativeWindowHandle
    if ([SuiviW32]::IsIconic($h)) { [SuiviW32]::ShowWindow($h, 9) | Out-Null }
    [SuiviW32]::SetForegroundWindow($h) | Out-Null
    Start-Sleep -Milliseconds 400
    $r = $grille.Current.BoundingRectangle
    $w = [int]$r.Width; $hh = [int]$r.Height; $k = 3
    $img = New-Object System.Drawing.Bitmap $w, $hh
    $g = [System.Drawing.Graphics]::FromImage($img); $g.CopyFromScreen([int]$r.X, [int]$r.Y, 0, 0, $img.Size); $g.Dispose()
    $grand = New-Object System.Drawing.Bitmap ($w * $k), ($hh * $k)
    $g = [System.Drawing.Graphics]::FromImage($grand)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($img, 0, 0, $w * $k, $hh * $k); $g.Dispose(); $img.Dispose()

    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    function Attendre($op, [Type]$type) { $t = $asTaskGen.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
    $moteur = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    $ms = New-Object System.IO.MemoryStream
    $grand.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $grand.Dispose(); $ms.Position = 0
    $flux = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
    $dec = Attendre ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($flux)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Attendre ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Attendre ($moteur.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    $ms.Dispose()

    # Mots avec leur position, regroupés en lignes du tableau
    $mots = @(foreach ($l in $res.Lines) { foreach ($m in $l.Words) {
      [pscustomobject]@{ T = $m.Text; X = $m.BoundingRect.X; Y = $m.BoundingRect.Y + $m.BoundingRect.Height / 2; H = $m.BoundingRect.Height } } })
    $lignes = @(); $cour = $null
    foreach ($m in ($mots | Sort-Object Y)) {
      if ($cour -and [Math]::Abs($m.Y - $cour.Y) -lt ($m.H * 0.6)) { $cour.M += $m }
      else { $cour = [pscustomobject]@{ Y = $m.Y; M = @($m) }; $lignes += $cour }
    }
    $reDate = '^\d{1,2}/\d{1,2}/\d{2,4}$'
    $xType = $null
    $entete = $lignes | Where-Object { ($_.M.T -join ' ') -match '(?i)poste' -and ($_.M.T -join ' ') -match '(?i)type|contrat|entr' } | Select-Object -First 1
    if ($entete) { $mt = $entete.M | Where-Object { $_.T -match '(?i)^type' } | Select-Object -First 1; if ($mt) { $xType = $mt.X } }
    foreach ($l in $lignes) {
      if ($l -eq $entete) { continue }
      $ms2 = @($l.M | Sort-Object X)
      $dates = @($ms2 | Where-Object { $_.T -match $reDate } | ForEach-Object { $_.T })
      if ($xType) {
        $poste = ($ms2 | Where-Object { $_.T -notmatch $reDate -and $_.X -lt ($xType - 10 * $k) } | ForEach-Object { $_.T }) -join ' '
        $contrat = ($ms2 | Where-Object { $_.T -notmatch $reDate -and $_.X -ge ($xType - 10 * $k) } | ForEach-Object { $_.T }) -join ' '
      } else {
        $poste = ($ms2 | Where-Object { $_.T -notmatch $reDate } | ForEach-Object { $_.T }) -join ' '; $contrat = ''
      }
      if (-not $poste) { continue }
      $postes += [ordered]@{ entree = ($dates | Select-Object -First 1); debut = $(if ($dates.Count -ge 2) { $dates[1] } else { '' }); fin = $(if ($dates.Count -ge 3) { $dates[2] } else { '' }); poste = $poste.Trim(); contrat = $contrat.Trim() }
    }
    $enCours = @($postes | Where-Object { -not $_.fin })
    if ($enCours.Count) { $posteActuel = $enCours[$enCours.Count - 1].poste } elseif ($postes.Count) { $posteActuel = $postes[$postes.Count - 1].poste }
  } catch { $avert += "Poste non lu (reconnaissance de texte) : $($_.Exception.Message)" }
}

# ---------------------------------------------------------------------
# 4. Envoyer la fiche à l'application (ou la déposer dans « Arrivées »)
# ---------------------------------------------------------------------
$fiche = [ordered]@{
  format = 'suivi-acte-1'; lu = (Get-Date -Format 's')
  date = $dateIso; heure = $heure; typeRdv = $typeRdv; lieu = $lieu; dn = $dn; salarie = $salarie
  employeurCode = $empCode; employeur = $empNom
  situation = $situation; notes = $notes; notesLues = $notesLues
  postes = @($postes); posteActuel = $posteActuel
}
$json = $fiche | ConvertTo-Json -Depth 5
if ($appli) {
  $wc = Client
  $wc.Headers.Add('Content-Type', 'application/json; charset=utf-8')
  $null = $wc.UploadString("$API/arrivees", 'POST', $json)
} else {
  $arr = Join-Path $dossier ('Arriv' + [char]0xE9 + 'es')
  if (-not (Test-Path $arr)) { New-Item -ItemType Directory -Path $arr | Out-Null }
  $nom = 'acte-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json'
  $tmp = Join-Path $arr ($nom + '.tmp')
  [IO.File]::WriteAllText($tmp, $json, (New-Object Text.UTF8Encoding $false))
  Move-Item -LiteralPath $tmp -Destination (Join-Path $arr $nom) -Force
}

# Début de visite (notes vides) : on passe directement sur la fenêtre de l'application,
# qui s'ouvre sur la consultation. Pas de message : une fenêtre de moins à fermer.
if ($appli -and $notesLues -and -not $notes -and -not $avert.Count) {
  $fen = $AE::RootElement.FindAll($TS::Children, $tout) |
    Where-Object { $_.Current.ClassName -like 'Chrome_WidgetWin*' -and $_.Current.Name -like '*Suivi entreprises*' } | Select-Object -First 1
  if ($fen) {
    $hf = [IntPtr]$fen.Current.NativeWindowHandle
    if ([SuiviW32]::IsIconic($hf)) { [SuiviW32]::ShowWindow($hf, 9) | Out-Null }
    [SuiviW32]::SetForegroundWindow($hf) | Out-Null
    return
  }
  # Le programme tourne sans fenêtre : le relancer la rouvre
  if (Test-Path $appliTxt) {
    $exe = (Get-Content $appliTxt -Encoding UTF8 -Raw).Trim()
    if ($exe -and (Test-Path $exe)) { Start-Process -FilePath $exe; return }
  }
}

# Petite confirmation qui se ferme toute seule
$f = New-Object System.Windows.Forms.Form
$f.Text = $TITRE; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'
$f.Size = New-Object System.Drawing.Size 520, 170; $f.FormBorderStyle = 'FixedToolWindow'
$lb = New-Object System.Windows.Forms.Label; $lb.Dock = 'Fill'; $lb.Padding = New-Object System.Windows.Forms.Padding 12
$lb.Font = New-Object System.Drawing.Font 'Segoe UI', 10
$lb.Text = "✓ Acte envoyé vers Suivi entreprises`n$empNom — $dateTxt$(if ($posteActuel) { "`nPoste : $posteActuel" })`n`nPassez sur la fenêtre Suivi entreprises pour l'importer." + $(if ($avert.Count) { "`n`n⚠ " + ($avert -join "`n⚠ ") } else { '' })
$f.Controls.Add($lb)
if ($avert.Count) { $f.Height = 260 }
$t = New-Object System.Windows.Forms.Timer; $t.Interval = $(if ($avert.Count) { 9000 } else { 3500 }); $t.Add_Tick({ $f.Close() }); $t.Start()
$f.ShowDialog() | Out-Null
}
catch {
  Write-Host ("ERREUR : " + $_.Exception.Message) -ForegroundColor Red
  Message ("Erreur pendant l'import :`n" + $_.Exception.Message) 'Error'
  exit 1
}
