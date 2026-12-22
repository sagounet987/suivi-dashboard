"use strict";
/* Consultation : dossiers des salariés, fiches de poste, trame de visite.
   - Les dossiers (nom, DN, visites) vivent dans la table chiffrée « dossiers », jamais dans S (données générales).
   - Les fiches de poste (S.postes) et le pense-bête (entreprise.pense) ne contiennent aucun nom de salarié.
   - Utilise les fonctions de index.html : S, R, api, ent, esc, fmt, today, openDlg, toast, render, save… */
const Consult = (() => {
  let D = new Map();          // fiches des salariés, par identifiant
  const V = new Map();        // visites déjà lues, par identifiant
  let bloque = '';            // message si les dossiers sont illisibles (clé absente)
  let C = null;               // visite en cours : rien n'est enregistré avant « copier la trame »
  const F = { sal: { q: '', f: 'tous' }, pos: { q: '', f: 'tous' } };
  const actif = () => Store.mode === 'api';
  const cp = o => JSON.parse(JSON.stringify(o));

  /* ---------- Champs, blocs d'examen, interrogatoire ---------- */
  const CH = [['taches', 'Tâches', 1], ['horaires', 'Horaires'], ['depl', 'Déplacements'], ['epi', 'EPI', 1], ['engins', "Conduite d'engins"], ['charges', 'Charges lourdes'], ['hauteur', 'Travail en hauteur']];
  const VIDE = Object.fromEntries(CH.map(([k]) => [k, '']));
  const QUEST = [['atmp', 'AT/MP récent', '0'], ['diff', 'Difficultés au travail', '0'], ['sf', 'SF', '0'], ['rel', 'Relations collègues', 'bonne'], ['atcd', 'Atcd & ttt', 'cf dossier médical'], ['evts', 'Evts de santé depuis la dernière VM', 'RAS'], ['tabac', 'Tabagisme', ''], ['audio', 'Audiogramme', 'NC'], ['som', 'Sommeil', "dort bien, pas d'endormissement diurne"]];
  const REPRIS = ['tabac', 'som', 'atcd'];   // repris d'une visite à l'autre ; l'examen, lui, ne l'est jamais
  /* Blocs d'examen : ceux de blocs.js, remplacés par la version de l'utilisateur s'il les a modifiés (S.settings.blocs) */
  const blocs = () => { const m = S.settings.blocs || {}; return [...BLOCS.map(b => m[b.id] ? { ...b, ...m[b.id], perso: true } : b), ...Object.values(m).filter(b => b.neuf)].filter(b => !b.retire); };
  const bloc = id => blocs().find(b => b.id === id);

  /* ---------- Fiches de poste ---------- */
  const poste = id => S.postes.find(x => x.id === id) || null;
  const cleIntitule = t => nettoieIntitule(t);
  const posteDe = (entId, intitule) => { const k = cleIntitule(intitule); return S.postes.find(x => x.entId === entId && (x.cles || []).includes(k)) || null; };
  /* Une fiche ne garde que ce qui diffère du modèle de métier tant qu'elle n'est pas confirmée. */
  function lire(x) {
    const m = metier(x?.mod);
    return { p: { ...VIDE, ...(m?.p || {}), ...(x?.p || {}) }, risques: [...(x?.risques || m?.risques || [])], blocs: x?.blocs || m?.blocs || [],
      q: x?.conf ? [] : (m?.q || []).filter(k => !(x?.rep || []).includes(k[0])), note: m?.note || '', conseils: m?.conseils || [], mod: m };
  }
  function creerPoste(entId, intitule) {
    const x = { id: uid(), entId, nom: joliIntitule(intitule), cles: [cleIntitule(intitule)], mod: trouveMetier(intitule)?.id || '', conf: '' };
    S.postes.push(x); return x;
  }
  const vieux = x => !!x?.conf && diffDays(x.conf, today()) > 365;
  const suivi = codes => critereSMR(codes).length ? 'SMR' : 'SMO';
  const court = codes => [...new Set(codes.map(c => RISQUES[c]?.[1] || c))].join(', ');
  function compter() {
    const n = new Map();
    D.forEach(f => { const c = n.get(f.posteId) || { n: 0, SMR: 0, SMO: 0 }; c.n++; if (f.cat) c[f.cat]++; n.set(f.posteId, c); });
    return id => n.get(id) || { n: 0, SMR: 0, SMO: 0 };
  }
  /* Conseils au salarié : ceux du métier, puis ceux des risques, sans doublon */
  const conseilsDe = (codes, propres) => [...new Set([...propres, ...codes.flatMap(c => RISQUES[c]?.[3] || [])])];
  const actionsDe = codes => [...new Set(codes.flatMap(c => RISQUES[c]?.[4] || []))];
  const maj1 = t => t.charAt(0).toUpperCase() + t.slice(1);

  /* ---------- Dossiers ---------- */
  const dnCle = t => { const n = String(t || '').replace(/\D/g, ''); return n ? String(parseInt(n, 10)) : ''; };
  const nomCle = t => norm(t).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').sort().join(' ');
  const contratCourt = t => { t = norm(t); return /interim|temporaire/.test(t) ? 'Intérim' : /apprenti/.test(t) ? 'Apprenti' : /\bcdi\b/.test(t) ? 'CDI' : /\bcdd\b/.test(t) ? 'CDD' : String(t).replace(/\(.*/, '').trim().toUpperCase(); };
  const age = d => { if (!d) return ''; const a = Math.floor(diffDays(d, today()) / 365.25); return a > 13 && a < 100 ? a : ''; };
  const depuisTxt = d => { if (!d) return ''; const j = diffDays(d, today()), m = Math.floor(j / 30.44); return m < 2 ? 'le ' + fmt(d) : m < 24 ? m + ' mois' : Math.floor(j / 365.25) + ' ans'; };
  const avant = f => (f.vus || []).filter(v => v.d < today()).at(-1);
  async function charger() {
    if (!actif()) return;
    bloque = '';
    try { D = new Map((await (await api('GET', '/api/dossiers')).json()).map(d => [d.id, d.fiche])); }
    catch (e) { if (e.status === 423) bloque = e.message; else toast('Dossiers illisibles : ' + e.message, true); }
  }
  async function visites(id) { if (!V.has(id)) V.set(id, (await (await api('GET', '/api/dossiers/' + id)).json()).visites || []); return V.get(id); }
  function envoyer(id, avecVisites) {
    const o = { fiche: D.get(id) }; if (avecVisites) o.visites = V.get(id) || [];
    return api('PUT', '/api/dossiers/' + id, JSON.stringify(o), { 'Content-Type': 'application/json' }).catch(e => { toast('⚠️ Dossier non enregistré : ' + e.message, true); throw e; });
  }
  /* Un n° DN peut être mal saisi et porté par deux personnes : il ne suffit pas, il faut aussi la même date de naissance
     ou, si elle manque, un nom en commun. */
  const mots = f => new Set(nomCle([f.nom, f.nais].filter(Boolean).join(' ')).split(' ').filter(x => x.length > 2));
  const communs = (f, o) => [...mots(o)].filter(x => mots(f).has(x)).length;
  const memePersonne = (f, o) => f.ne && o.ne ? f.ne === o.ne : communs(f, o) > 0;
  /* Le salarié d'un acte : par n° DN, sinon par nom exact s'il est seul à le porter */
  function trouver(d) {
    const dn = dnCle(d.dn);
    const o = { nom: d.salarie }, memes = dn ? [...D].filter(([, f]) => dnCle(f.dn) === dn && (!nomCle(d.salarie) || memePersonne(f, o))).sort((a, b) => communs(b[1], o) - communs(a[1], o)) : [];
    if (memes.length) return memes[0][0];
    const k = nomCle(d.salarie); if (!k) return null;
    const l = [...D].filter(([, f]) => (nomCle(f.nom) === k || (f.nais && nomCle(f.nais + ' ' + String(f.nom).split(' ').slice(1).join(' ')) === k)) && !(dn && dnCle(f.dn)));
    return l.length === 1 ? l[0][0] : null;
  }
  const amenagements = id => { const f = D.get(id), k = nomCle(f?.nom); return S.amenagements.filter(a => a.dosId === id || (!a.dosId && k && nomCle(a.salarie) === k && a.entId === f.entId)); };

  /* ---------- Arrivée d'un acte (Ctrl+Alt+S) ---------- */
  const DEBUT = d => d.notesLues !== false && !String(d.notes || '').trim();   // notes générales vides : la visite commence
  /* Appelée par checkArrivees : ouvre la consultation pour un début de visite ; laisse les fins de visite à l'import habituel. */
  async function actes(liste) {
    if (!actif() || bloque) return liste;
    const debuts = liste.filter(x => DEBUT(x.data) && String(x.data.salarie || x.data.dn || '').trim());
    if (!debuts.length) return liste;
    for (const x of debuts) { await ouvrirActe(x.data); try { await api('DELETE', '/api/arrivees/' + encodeURIComponent(x.name)); } catch (e) { console.warn(e); } }
    return liste.filter(x => !debuts.includes(x));
  }
  async function rattacher(d) {   // retrouve ou crée le dossier, l'entreprise et la fiche de poste de l'acte
    let entId = guessEnt(d), neuf = false;
    if (!entId && d.employeur) { const e = nouvelleEntreprise(d.employeur, d.employeurCode); entId = e.id; }
    let id = trouver(d);
    if (!id) { id = uid(); neuf = true; D.set(id, { nom: (d.salarie || 'Salarié').trim(), dn: String(d.dn || '').replace(/\D/g, ''), vus: [], ec: {}, q: {} }); V.set(id, []); }
    const f = D.get(id), p = (d.postes || []).find(x => x.poste === d.posteActuel) || {};
    if (!f.dn && d.dn) f.dn = String(d.dn).replace(/\D/g, '');
    const connu = d.posteActuel && posteDe(entId || f.entId, d.posteActuel);
    if (entId && f.entId !== entId) { f.entId = entId; f.posteId = ''; f.ec = {}; }
    if (connu && connu.id !== f.posteId) { f.posteId = connu.id; f.ec = {}; }
    else if (!f.posteId && d.posteActuel && f.entId) { const proche = proches(f.entId, d.posteActuel); if (proche.length !== 1) f.posteId = creerPoste(f.entId, d.posteActuel).id; else { proche[0].cles.push(cleIntitule(d.posteActuel)); f.posteId = proche[0].id; } }
    if (d.posteActuel) f.intitule = d.posteActuel;
    if (p.contrat && /cdi|cdd|interim|temporaire|apprenti/.test(norm(p.contrat))) f.contrat = contratCourt(p.contrat);
    const en = (p.entree || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (en) f.embauche = `${en[3]}-${pad(en[2])}-${pad(en[1])}`;
    save(); return { id, neuf };
  }
  /* Même intitulé à une faute de lecture près (« MACON FERRAIILLEUR ») */
  function proches(entId, intitule) {
    const k = cleIntitule(intitule), dist = (a, b) => { const l = [...Array(b.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { let p = i - 1; l[0] = i; for (let j = 1; j <= b.length; j++) { const t = l[j]; l[j] = Math.min(l[j] + 1, l[j - 1] + 1, p + (a[i - 1] !== b[j - 1])); p = t; } } return l[b.length]; };
    return S.postes.filter(x => x.entId === entId && x.cles.some(c => c.length > 4 && dist(c, k) <= Math.max(1, Math.floor(k.length / 9))));
  }
  async function ouvrirActe(d) {
    const { id, neuf } = await rattacher(d), f = D.get(id), v = avant(f);
    if (neuf) await envoyer(id, true);
    commencer(id, d.typeRdv || '');
    R.page = 'consult'; if (dlg.open) dlg.close(); render(); if ($('main')) $('main').scrollTop = 0;
    toast(v ? `${f.nom} : déjà vu le ${fmt(v.d)}` : neuf ? `Dossier créé : ${f.nom}` : `${f.nom} : dans votre liste, première visite ici`);
  }
  /* Fin de visite importée par la fenêtre habituelle : on garde aussi les notes dans le dossier. */
  async function finDeVisite(d, amen) {
    if (!actif() || bloque || !String(d.salarie || d.dn || '').trim()) return;
    const { id } = await rattacher(d);
    if (amen) amen.dosId = id;
    if (String(d.notes || '').trim()) await noter(id, d.typeRdv || 'Visite', d.notes.trim(), /^\d{4}-\d\d-\d\d$/.test(d.date || '') ? d.date : today());
    else await envoyer(id);
  }
  async function noter(id, type, texte, date = today()) {
    const f = D.get(id), l = await visites(id); f.vus = f.vus || [];
    const x = l.find(v => v.d === date), y = f.vus.find(v => v.d === date);
    if (x) { x.tr = texte; x.t = type || x.t; } else { l.push({ d: date, t: type, tr: texte }); l.sort((a, b) => a.d < b.d ? -1 : 1); }
    if (y) y.t = type || y.t; else { f.vus.push({ d: date, t: type }); f.vus.sort((a, b) => a.d < b.d ? -1 : 1); }
    await envoyer(id, true);
  }
  function nouvelleEntreprise(nom, code) {
    const e = { id: uid(), nom: String(nom).trim(), couleur: COLORS[S.entreprises.length % COLORS.length], activite: '', lieu: '', effectif: '', ficheDate: '', duerpDate: '', notes: '', contacts: [], codes: code ? [String(parseFloat(code) || code)] : [] };
    S.entreprises.push(e); return e;
  }

  /* ---------- Visite en cours ---------- */
  function commencer(id, type = '') {
    const f = D.get(id), q = { bien: '', stress: '', concl: '' }; QUEST.forEach(([k, , d]) => { q[k] = d; });
    const rep = REPRIS.filter(k => f.q?.[k] && f.q[k] !== q[k]); rep.forEach(k => { q[k] = f.q[k]; });
    C = { dos: id, type, emb: /embauche/i.test(type), q, rep, sal: { contrat: f.contrat || '', depuis: depuisTxt(f.embauche), chantier: f.chantier || '', exp: '' }, man: {}, pos: {}, neg: {}, m: { taille: f.taille || '' }, presc: [], ouvert: {}, complet: {}, cons: [], tab: 'trame', libre: null, cop: '', exam: '', edit: false, det: false, tout: false };
    const au = dernier(f, 'audio'); chargerPoste(f.ec); if (au?.f) C.q.audio = `${au.r} (${fmt(au.f)})`;
  }
  function chargerPoste(ec) {
    const x = poste(D.get(C.dos).posteId), l = lire(x); C.pid = x?.id || ''; C.mod = !!(x?.mod || x?.conf || x?.p);
    C.p = { ...l.p, ...(ec?.p || {}) }; C.risques = ec?.risques ? [...ec.risques] : l.risques;
    
  }
  /* Affiché d'office : bloc commun, type de visite, risque du poste, modèle de métier ; un clic l'ajoute ou le retire */
  const auVisite = b => b.quand === 'toujours' || (b.quand === 'embauche' && C.emb) || (b.quand === 'reprise' && /reprise/i.test(C.type));
  const actifs = () => { const l = lire(poste(C.pid)); return blocs().filter(b => C.man[b.id] ?? (auVisite(b) || l.blocs.includes(b.id) || (b.de || []).some(r => C.risques.includes(r)))); };
  const intitulePoste = () => { const x = poste(C.pid), f = D.get(C.dos); return `${x?.nom || 'Poste'}${f.entId ? ' à ' + entName(f.entId).toUpperCase() : ''}`; };
  const contrat = () => [C.sal.contrat, C.sal.depuis && 'depuis ' + C.sal.depuis].filter(Boolean).join(' ');
  /* Une réponse « oui » (ou un geste anormal) remplace la formule normale. Rien n'est affirmé deux fois. */
  const cleQ = (b, x) => b.id + '|' + x.q;
  /* L'essentiel d'abord (p) : le reste vient avec « Tout le bloc », ou tout seul dès qu'une réponse est anormale.
     Une question déjà posée par un autre bloc affiché (deja) attend aussi. La trame n'affirme que ce qui est affiché. */
  const touche = b => [...(b.q || []), ...(b.g || [])].some(x => C.pos[cleQ(b, x)]);
  const entier = b => C.complet[b.id] ?? (!!b.plein || touche(b));
  function essentiel(b, k) {
    const l = b[k] || []; if (entier(b)) return l;
    const ids = l.some(x => x.deja) ? actifs().map(z => z.id) : [];
    return l.filter(x => (x.p && !(x.deja || []).some(i => ids.includes(i))) || C.neg[cleQ(b, x)]);
  }
  const aDire = b => [...essentiel(b, 'q'), ...essentiel(b, 'g')].filter(x => x.demande && !C.neg[cleQ(b, x)] && !C.pos[cleQ(b, x)]);
  function lignesBloc(b, dits) {
    const dire = (l) => { const pos = [], neg = [];
      (l || []).forEach(x => { const p = C.pos[cleQ(b, x)]; if (p) pos.push(x.oui + (p.d ? ' (' + p.d + ')' : '')); else if (x.non && !dits.has(x.non) && (!x.demande || C.neg[cleQ(b, x)])) { dits.add(x.non); neg.push(x.non); } });
      return [pos.length && pos.join(', ').toUpperCase().slice(0, 1) + pos.join(', ').slice(1), neg.join(', ')].filter(Boolean).join(' ; '); };
    return { q: dire(essentiel(b, 'q')), g: dire(essentiel(b, 'g')) };
  }
  const imc = () => { const p = parseFloat(String(C.m.poids).replace(',', '.')), t = parseFloat(String(C.m.taille).replace(',', '.')); return p > 25 && t > 100 ? Math.round(p / (t / 100) ** 2 * 10) / 10 : 0; };
  const nb = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isNaN(n) ? null : n; };
  /* Seuils visuels du poste : 1 véhicule léger et engins, 2 groupe lourd (arrêté n° 1285 PR du 30/06/2026) */
  const niveauVision = a => Math.max(0, ...a.map(b => b.av || 0));
  function vision(a) {
    const av = niveauVision(a), od = nb(C.m.od), og = nb(C.m.og), bi = nb(C.m.bino), lu = [od !== null && 'OD ' + C.m.od + '/10', og !== null && 'OG ' + C.m.og + '/10', bi !== null && 'binoculaire ' + C.m.bino + '/10'].filter(Boolean).join(', ');
    let ko = ''; if (av === 1 && bi !== null && bi < 5) ko = 'binoculaire < 5/10, seuil non atteint'; if (av === 2 && od !== null && og !== null && (Math.max(od, og) < 8 || Math.min(od, og) < 1)) ko = 'seuil 8/10 et 1/10 non atteint';
    return { av, lu, ko };
  }
  /* Assemblage : chaque élément une seule fois, le seuil visuel le plus strict l'emporte. e : ligne d'examen */
  function trame() {
    const a = actifs(), L = [], add = (t, e) => L.push({ t, e: !!e }), p = C.p, q = C.q, dits = new Set(), v = vision(a), m = C.m;
    add(`Poste (${today().slice(0, 4)}): ${[intitulePoste(), contrat()].filter(Boolean).join(', ')}${C.sal.chantier ? ' - ' + C.sal.chantier : ''}`);
    if (C.sal.exp) add('Expérience: ' + C.sal.exp);
    add('Tâches: ' + p.taches); add('Horaires: ' + p.horaires); add('Deplacement W: ' + p.depl); add('Expo pro: ' + court(C.risques)); add('EPI: ' + p.epi); add("Conduite d'engins: " + p.engins); add('Charges lourdes: ' + p.charges); add('Travail en hauteur: ' + p.hauteur); add('');
    add('AT/MP récent: ' + q.atmp); add('Difficultés rapportées au travail: ' + q.diff); add('SF: ' + q.sf); add(`Bien etre W: ${q.bien}/10`); add('Stress au W: ' + (q.stress === '' ? '' : q.stress + '/10')); add('Relations collègues: ' + q.rel); add('');
    add('Atcd & ttt: ' + q.atcd); add('Evts de santé depuis la dernière VM: ' + q.evts); add('Tabagisme: ' + q.tabac); add('Audiogramme: ' + q.audio); add('Sommeil: ' + (a.some(b => (b.q || []).some(x => x.som && C.pos[cleQ(b, x)])) ? q.som.replace(/,?\s*pas d'endormissement diurne/i, '') : q.som));
    const mes = [m.ta && 'TA ' + m.ta, m.poids && m.poids + ' kg', imc() && 'IMC ' + String(imc()).replace('.', ',')].filter(Boolean).join(', '); if (mes) add(mes);
    if (v.av && v.ko) add(`Vision: ${v.lu}, ${v.ko}`, 1);   // jamais « seuil atteint » à côté d'une mesure qui dit le contraire
    else if (v.av) { add(`Vision: ${v.lu ? v.lu + ', ' : ''}${v.av === 1 ? 'acuité binoculaire >= 5/10e, champ visuel >= 120° horizontal et 40° vertical' : 'meilleur oeil >= 8/10e, moins bon >= 1/10e, champ visuel >= 160° horizontal et 60° vertical'}`, 1); }
    else if (v.lu || !a.some(b => b.vue)) add('Vision: ' + (v.lu || 'ras'), 1);
    add('');
    a.forEach(b => { const x = lignesBloc(b, dits); if (x.q) add(`${b.t || b.l}: ${x.q}`); if (x.g) add(`${x.q ? 'Examen ' + (b.t || b.l).replace(/^[A-ZÀ-Ü](?=[a-zà-ÿ])/, c => c.toLowerCase()) : b.t || b.l}: ${x.g}`, 1); });
    if (C.presc.length) { add(''); add('Prescrit: ' + C.presc.map(k => EXAMENS[k]?.nom || k).join(', ')); }
    if (C.cons.length) add('Conseils donnés: ' + C.cons.join(' ; '));
    add(''); add('Conclusion: ' + q.concl);
    return L;
  }
  const signature = L => L.filter(x => x.e).map(x => x.t).join('|');
  const texte = () => C.libre ?? trame().map(l => l.t).join('\n');
  function synthese() {
    const p = C.p, oui = x => x && !/^non\b/i.test(x), sansOui = x => x.replace(/^oui,?\s*/i, ''), r = critereSMR(C.risques), lib = C.risques.map(libelle).join(', ');
    const l = [`${today().slice(0, 4)} ${[intitulePoste(), contrat()].filter(Boolean).join(', ')}`, C.sal.chantier, p.taches + (oui(p.charges) && sansOui(p.charges) ? ', charges ' + sansOui(p.charges) : ''), C.sal.exp, p.horaires, C.risques.length && 'Expo W: ' + court(C.risques), oui(p.depl) && 'déplacements ' + sansOui(p.depl), oui(p.epi) && 'EPI ' + p.epi, oui(p.engins) ? sansOui(p.engins) || "conduite d'engins" : p.engins && "Pas de conduite d'engins"].filter(Boolean).join(' - ');
    return [l, r.length ? `Oui poste SMR (${r.join(' ; ')}) : ${lib}` : `Non poste SMO (aucune exposition SMR)${lib ? ' : ' + lib : ''}`];
  }
  /* ---------- Examens complémentaires : prescrits, faits, à refaire ---------- */
  const dernier = (f, id) => (f.ex || []).filter(x => x.id === id).at(-1);
  const attendu = x => !!(x.tous || (x.tousSi || []).some(r => C.risques.includes(r)) || (x.age && age(D.get(C.dos).ne) >= x.age));
  const pasDe = (x, n) => x.paliers ? x.paliers[Math.min(n, x.paliers.length - 1)] : x.mois || 0;   // n : nombre de résultats déjà notés
  function examensDuPoste() {
    const f = D.get(C.dos), l = new Map(), faits = id => (f.ex || []).filter(y => y.id === id && y.f).length;
    actifs().forEach(b => (b.x || []).forEach(x => {
      const y = l.get(x.id) || l.set(x.id, { id: x.id, blocs: [], cas: [], tous: false, pas: 0, rythme: '' }).get(x.id), at = attendu(x), p = at ? pasDe(x, faits(x.id)) : 0;
      y.cas.push(x); if (!y.blocs.includes(b.l)) y.blocs.push(b.l);
      if (at) { if (!y.tous || (p && (!y.pas || p < y.pas))) Object.assign(y, { pour: x.pour, debut: x.debut, rythme: x.rythme }); y.tous = true; if (p && (!y.pas || p < y.pas)) y.pas = p; }
    }));
    (f.ex || []).forEach(x => { if (!l.has(x.id)) l.set(x.id, { id: x.id, blocs: [], cas: [], pas: 0 }); });
    return [...l.values()].map(x => { const d = dernier(f, x.id), du = d?.s || ''; return { ...x, nom: EXAMENS[x.id]?.nom || x.id, d, du, etat: d?.p && !d.f ? 'attente' : d?.f ? (du && du <= today() ? 'refaire' : 'fait') : 'jamais' }; });
  }
  function resultatForm(dos, id) {
    const f = D.get(dos), d = dernier(f, id), nom = EXAMENS[id]?.nom || id, x = C?.dos === dos ? examensDuPoste().find(y => y.id === id) : null, n = (f.ex || []).filter(y => y.id === id && y.f).length;
    const suivant = de => { const c = (x?.cas || []).filter(attendu).map(y => pasDe(y, n)).filter(Boolean); return c.length ? addMonths(de, Math.min(...c)) : ''; };
    openDlg(`<h3>${esc(nom)}</h3>${EXAMENS[id]?.lire ? `<div class="acte-info">${esc(EXAMENS[id].lire)}</div>` : ''}<label class="f">Résultat<input name="r" required placeholder="normal, ou ce qui ne l'est pas" autofocus></label><div class="row2"><label class="f">Fait le<input type="date" name="f" required value="${today()}" max="${today()}"></label><label class="f">À refaire le <span class="hint">(facultatif)</span><input type="date" name="s" value="${suivant(today())}"></label></div>${x?.rythme ? `<p class="small muted">${esc(x.rythme)}.</p>` : ''}
      <div class="actions"><span class="grow"></span><button type="button" class="btn" data-close>Annuler</button><button class="btn pri">Enregistrer</button></div>`,
      async fd => { f.ex = f.ex || []; const o = { id, f: fd.get('f'), r: fd.get('r').trim() }; if (fd.get('s')) o.s = fd.get('s'); if (d?.p && !d.f) Object.assign(d, o); else f.ex.push(o); f.ex.sort((a, b) => (a.f || a.p) < (b.f || b.p) ? -1 : 1); if (id === 'audio' && C?.dos === dos) C.q.audio = `${o.r} (${fmt(o.f)})`; await envoyer(dos); },
      form => { let main = false; form.elements.s.oninput = () => { main = true; }; form.elements.f.onchange = () => { if (!main) form.elements.s.value = suivant(form.elements.f.value); }; });
  }
  const memes = (a, b) => [...a].sort().join() === [...b].sort().join();
  function ecarts() {
    const x = poste(C.pid); if (!x?.conf) return [];
    const l = lire(x), e = CH.filter(([k]) => C.p[k] !== l.p[k]).map(c => c[1]); if (!memes(C.risques, l.risques)) e.push('Risques'); return e;
  }
  function figer(x) { x.p = cp(C.p); x.risques = [...C.risques]; x.conf = today(); delete x.rep; }   // la fiche devient la référence pour les prochains
  async function copier() {
    const L = trame(), t = texte(), id = C.dos, f = D.get(id), x = poste(C.pid);
    C.exam = signature(L); C.cop = t;
    presse(t, 'Trame copiée : Ctrl+V dans votre logiciel.');
    if (x) {
      if (!x.conf) figer(x);
      const l = lire(x), p = Object.fromEntries(CH.filter(([k]) => C.p[k] !== l.p[k]).map(([k]) => [k, C.p[k]]));
      f.ec = {}; if (Object.keys(p).length) f.ec.p = p; if (!memes(C.risques, l.risques)) f.ec.risques = [...C.risques];
      if (!f.ec.p && !f.ec.risques) x.conf = today();   // vue sans changement : la fiche est confirmée
      save();
    }
    C.presc.forEach(k => { const d = dernier(f, k); if (!(d?.p && !d.f)) (f.ex = f.ex || []).push({ id: k, p: today() }); });
    if (nb(C.m.taille)) f.taille = C.m.taille;
    f.contrat = C.sal.contrat; f.chantier = C.sal.chantier; f.q = Object.fromEntries(REPRIS.map(k => [k, C.q[k]]));
    await noter(id, C.type || 'Visite', t);
  }
  async function presse(t, m) { try { await navigator.clipboard.writeText(t); toast(m); } catch { toast('Copie refusée par le navigateur : sélectionnez le texte puis Ctrl+C.', true); } }

  /* ---------- Affichage : consultation ---------- */
  const b = (a, t, c = 'btn sm', d = '') => `<button type="button" class="${c}" data-c="${a}" ${d}>${t}</button>`;
  const btnC = b;   // « b » est souvent un bloc plus bas
  const badge = s => `<span class="b ${s === 'SMR' ? 'vio' : 'grey'}">${s}</span>`;
  const optModeles = sel => [...new Set(METIERS.map(m => m.sect))].map(g => `<optgroup label="${esc(g)}">${METIERS.filter(m => m.sect === g).map(m => opt(m.id, m.nom, m.id === sel)).join('')}</optgroup>`).join('');
  const ouvert = () => `<div class="card"><h2>🔒 Dossiers à rouvrir</h2><p>${esc(bloque)}.</p><p class="small muted">La clé de secours vous a été donnée lors de l'import de votre liste. Elle est nécessaire après un changement de PC ou une réinstallation de Windows.</p>
    <div class="ajout"><input class="fi" id="cle-in" placeholder="ABCD-EFGH-…" aria-label="Clé de secours">${b('cleOk', 'Rouvrir les dossiers', 'btn pri')}</div></div>`;
  function pageConsult() {
    if (bloque) return `<div class="head"><h1 class="grow">Consultation</h1></div>${ouvert()}`;
    if (!C || !D.has(C.dos)) {
      const l = [...D].filter(([, f]) => f.vus?.length).sort((x, y) => x[1].vus.at(-1).d < y[1].vus.at(-1).d ? 1 : -1).slice(0, 12);
      return `<div class="head"><h1 class="grow">Consultation</h1></div>
        <div class="card"><h2>Commencer une visite</h2><p>Acte ouvert dans votre logiciel, <b>Ctrl+Alt+S</b> : le salarié s'ouvre ici avec son poste. Ou cherchez-le :</p>
        <input class="fi" id="cherche" data-filtre="sal" value="${esc(F.sal.q)}" placeholder="Nom, DN, entreprise ou poste" aria-label="Chercher un salarié"></div>
        ${F.sal.q.trim().length > 1 ? tableSalaries(filtrerSalaries().slice(0, 30)) : l.length ? `<div class="sec">Dernières visites</div>${tableSalaries(l)}` : D.size ? '' : accueil()}`;
    }
    return `<div class="cons"><div>${gauche()}</div><div class="droite" id="c-droite">${droite()}</div></div>`;
  }
  function gauche() {
    const id = C.dos, f = D.get(id), x = poste(C.pid), l = lire(x), v = avant(f), a = actifs(), tous = blocs(), e = f.entId && ent(f.entId), s = suivi(C.risques);
    const nPoste = x ? [...D.values()].filter(y => y.posteId === x.id).length : 0;
    const chip = k => { const on = a.some(z => z.id === k.id); return `<button type="button" class="chip ${on ? 'sel' : ''}" aria-pressed="${on}" data-c="bloc" data-id="${k.id}">${esc(k.l)}</button>`; }, reste = tous.filter(k => !a.some(z => z.id === k.id));
    const chips = a.map(chip).join(''), autres = [...FAMILLES, ['Vos blocs', tous.filter(k => k.neuf).map(k => k.id)]].map(([t, ids]) => { const l = reste.filter(k => ids.includes(k.id)); return l.length ? `<div class="fam"><span>${esc(t)}</span><div class="chips" style="margin:0">${l.map(chip).join('')}</div></div>` : ''; }).join('');
    const ech = (k, t) => `<div class="ech"><span>${t}</span>${[...Array(11).keys()].map(n => `<button type="button" class="${C.q[k] === n ? 'on' : ''}" data-c="note" data-k="${k}" data-n="${n}" aria-label="${t} ${n} sur 10">${n}</button>`).join('')}</div>`;
    const cons = conseilsDe(C.risques, l.conseils), consVus = C.tout ? cons : cons.slice(0, 6);
    return `<div class="card"><h2 class="qui"><span class="grow">${esc(f.nom)}<small>${[f.dn && 'DN ' + esc(f.dn), age(f.ne) && age(f.ne) + ' ans'].filter(Boolean).join(' · ')}</small></span>
        ${C.type ? `<span class="b ${C.emb ? 'vio' : 'grey'}">${esc(C.type)}</span>` : ''}<span class="b ${v ? 'green' : 'grey'}">${v ? 'Déjà vu le ' + fmt(v.d) : 'Première visite ici'}</span></h2>
      <div class="ligne"><b>${esc([e?.nom || 'Entreprise ?', x?.nom || 'Poste ?', contrat()].filter(Boolean).join(' · '))}</b>${b('dossier', 'Son dossier', 'btn sm', `data-id="${id}"`)}${b('det', C.det ? 'Replier' : 'Modifier')}</div>
      ${f.cat && l.mod && f.cat !== s ? `<div class="bande grise">Déclaré <b>${esc(f.cat)}</b> dans votre liste, <b>${s}</b> d'après les risques du poste.</div>` : ''}
      ${amenagements(id).map(m => `<div class="bande ${m.etat === 'termine' || m.etat === 'en_place' ? 'verte' : 'orange'}"><b>🛠️ Aménagement : ${ETATS[m.etat]?.l.toLowerCase() || ''}</b><div>${esc(m.amenagement)}</div><div class="small muted">Préconisé le ${fmt(m.debut)}${m.prochaine ? ', à vérifier le ' + fmt(m.prochaine) : ''}</div>${m.etat === 'termine' ? '' : `<button type="button" class="btn sm" data-act="verif" data-id="${m.id}">Vérifié…</button>`}</div>`).join('')}
      ${C.det || C.emb ? `<div class="detail">${C.det ? `<div class="row2"><label class="f">Entreprise<select id="c-ent"><option value="">Choisir…</option>${S.entreprises.slice().sort((p, q) => p.nom.localeCompare(q.nom, 'fr')).map(y => opt(y.id, y.nom, y.id === f.entId)).join('')}</select></label>
        <label class="f">Poste<select id="c-poste"><option value="">Choisir…</option>${S.postes.filter(y => y.entId === f.entId).sort((p, q) => p.nom.localeCompare(q.nom, 'fr')).map(y => opt(y.id, y.nom, y.id === C.pid)).join('')}<option value="+">＋ Autre poste…</option></select></label></div>` : ''}
        <div class="chips" style="margin:0 0 10px">${[...new Set(['CDI', 'CDD', 'Intérim', 'Apprenti', C.sal.contrat].filter(Boolean))].map(k => `<button type="button" class="chip ${C.sal.contrat === k ? 'sel' : ''}" data-c="contrat" data-k="${esc(k)}">${esc(k)}</button>`).join('')}<span class="grow"></span><button type="button" class="chip ${C.emb ? 'sel' : ''}" aria-pressed="${C.emb}" data-c="emb">Embauche</button></div>
        <div class="row2"><label class="f">Depuis<input id="cs-depuis" data-s="depuis" value="${esc(C.sal.depuis)}"></label><label class="f">Chantier ou site<input id="cs-chantier" data-s="chantier" value="${esc(C.sal.chantier)}"></label></div>
        <label class="f">Expérience avant ce poste<input id="cs-exp" data-s="exp" value="${esc(C.sal.exp)}"></label></div>` : ''}</div>
    ${e ? pense(e) : ''}
    <div class="card"><h2><span class="grow">Poste${nPoste > 1 ? ` <span class="small muted" style="font-weight:400">${nPoste} salariés</span>` : ''}</span>${x?.conf ? b('edit', C.edit ? 'Replier' : 'Modifier') : ''}<span id="c-smr">${C.mod ? badge(s) : ''}</span>${x ? x.conf ? `<span class="b ${vieux(x) ? 'amber' : 'green'}">${vieux(x) ? 'À revérifier, vue' : 'Confirmée'} le ${fmt(x.conf)}</span>` : '<span class="b amber">À confirmer</span>' : ''}</h2>
      ${!x ? '<p class="muted">Choisissez l\'entreprise et le poste avec « Modifier », ci-dessus.</p>' : !C.mod ? choixModele(x) : `${questions(l.q, l.note)}
      ${C.edit || !x.conf ? `<div class="row2">${CH.map(([k, t, w]) => `<label class="f ${w ? 'large' : ''}">${t}${w ? `<textarea id="cp-${k}" data-p="${k}" rows="2">${esc(C.p[k])}</textarea>` : `<input id="cp-${k}" data-p="${k}" value="${esc(C.p[k])}">`}</label>`).join('')}</div>` : `<div class="kv">${CH.map(([k, t]) => `<div class="k">${t}</div><div>${esc(C.p[k])}</div>`).join('')}</div>`}`}
      <div id="c-ecart">${ecartHtml()}</div></div>
    <div class="card"><h2><span class="grow">Blocs de ce poste</span>${b('blocsTous', C.blocsTous ? 'Replier' : '＋ Ajouter un bloc')}</h2><div class="chips" style="margin:0">${chips}</div>${C.blocsTous ? autres : ''}<p class="small muted" style="margin:10px 0 0">Un seul bouton : c'est normal tant que vous ne cliquez pas. Deux boutons : rien ne s'écrit sans votre clic.</p></div>
    ${a.filter(k => k.q?.length || k.g?.length).map(carteBloc).join('')}
    ${carteExamens()}
    ${carteMesures()}
    <div class="card"><h2>Interrogatoire</h2>${ech('bien', 'Bien-être W')}${ech('stress', 'Stress au W')}
      <div class="row2">${QUEST.map(([k, t]) => `<label class="f ${k === 'som' ? 'large' : ''}">${esc(t)}${C.rep.includes(k) ? ' <span class="repris">repris de la dernière visite</span>' : ''}<input id="cq-${k}" data-q="${k}" value="${esc(C.q[k])}" spellcheck="false"></label>`).join('')}</div>
      <label class="f">Conclusion<textarea id="cq-concl" data-q="concl" rows="2" spellcheck="false">${esc(C.q.concl)}</textarea></label></div>
    ${cons.length ? `<div class="card"><h2><span class="grow">Conseils de prévention</span><span class="small muted" style="font-weight:400">cochés = notés dans la trame</span></h2>
      <div class="conseils">${consVus.map(t => `<label><input type="checkbox" data-conseil="${esc(t)}" ${C.cons.includes(t) ? 'checked' : ''}> ${esc(maj1(t))}</label>`).join('')}</div>${cons.length > 6 ? b('toutCons', C.tout ? 'Réduire' : `Voir les ${cons.length}`) : ''}</div>` : ''}`;
  }
  /* Un bloc : ce qu'on demande, ce qu'on regarde. « Oui » ou « Anormal » ouvre la conduite à tenir et change la trame. */
  function rang(b, x, mot) {
    const k = cleQ(b, x), p = C.pos[k], ch = x.ch || (mot === 'Oui' ? ['Non', 'Oui'] : ['Normal', 'Anormal']);
    return `<div class="gq ${p ? 'pos' : ''}"><div class="gq-l"><span>${esc(x.q)}${x.c ? `<small>${esc(x.c)}</small>` : ''}</span>${x.demande ? `<button type="button" class="chip ${C.neg[k] ? 'sel' : ''}" aria-pressed="${!!C.neg[k]}" data-c="repNon" data-k="${esc(k)}">${esc(ch[0])}</button>` : ''}<button type="button" class="chip ${p ? 'sel' : ''}" aria-pressed="${!!p}" data-c="rep" data-k="${esc(k)}">${esc(ch[1])}</button></div>${p ? `<input class="fi" id="rp-${idHtml(k)}" data-rep="${esc(k)}" value="${esc(p.d)}" placeholder="${esc(x.ph ? 'Préciser : ' + x.ph : 'Précision pour la trame, facultatif')}" aria-label="Précision : ${esc(x.q)}" spellcheck="false">${x.alors ? `<div class="alors">→ ${esc(x.alors)}</div>` : ''}` : ''}</div>`;
  }
  const idHtml = k => k.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 60);
  function carteBloc(b) {
    const n = [...(b.q || []), ...(b.g || [])].filter(x => C.pos[cleQ(b, x)]).length, ferme = C.ouvert[b.id] === false, plus = (b.q || []).length + (b.g || []).length - essentiel(b, 'q').length - essentiel(b, 'g').length;
    return `<div class="card bloc"><h2><button type="button" class="bloc-t grow" aria-expanded="${!ferme}" data-c="plier" data-id="${b.id}">${ferme ? '▸' : '▾'} ${esc(b.l)}</button>${n ? `<span class="b red">${n} anormal${n > 1 ? 's' : ''}</span>` : ''}${btnC('blocMod', 'Modifier', 'btn sm ghost', `data-id="${b.id}"`)}</h2>
      ${ferme ? '' : `${b.idee ? `<p class="idee">${esc(b.idee)}</p>` : ''}${essentiel(b, 'q').map(x => rang(b, x, 'Oui')).join('')}${essentiel(b, 'g').length ? `<div class="gq-t">À l'examen</div>${essentiel(b, 'g').map(x => rang(b, x, 'Anormal')).join('')}` : ''}<div class="bas-bloc">${aDire(b).length > 1 ? btnC('toutNon', 'Tout demandé, rien à signaler', 'btn sm', `data-id="${b.id}"`) : ''}${plus > 0 ? btnC('complet', `Tout le bloc (+${plus})`, 'btn sm', `data-id="${b.id}"`) : entier(b) && [...(b.q || []), ...(b.g || [])].some(x => !x.p) ? btnC('complet', "L'essentiel seulement", 'btn sm', `data-id="${b.id}"`) : ''}</div>${reperes(b)}`}</div>`;
  }
  /* Repères : un point par ligne, l'essentiel en gras devant */
  const li = (t, l) => l?.length ? `<div class="k">${t}</div><div>${l.map(x => `<div class="rp">${x}</div>`).join('')}</div>` : '';
  const phrase = l => l.filter(Boolean).map(t => maj1(esc(t)).replace(/\.$/, '')).join('. ');
  const reperes = (b, ouvert) => {
    const h = li('Orienter', (b.o || []).map(x => `<b>${esc(x.si)}</b><br>${esc(x.faire)}${x.quand ? ` <i>${esc(x.quand)}</i>` : ''}`)) + li('Aptitude', (b.apt || []).map(esc))
      + li('Tableaux de MP (Polynésie)', (b.mp || []).map(x => `<b>${esc(x[0])}</b> ${esc(x[1])}${x[2] ? ` <i>${esc(x[2])}</i>` : ''}`))
      + li('Examens', (b.x || []).map(x => `<b>${esc(EXAMENS[x.id]?.nom || x.id)}</b>${x.statut === 'pf' ? ' (obligation en Polynésie)' : x.statut === 'faible' ? ' (usage, preuve faible)' : ''}<br>${phrase([x.pour, x.debut, x.rythme])}`))
      + li('À lui dire, à faire faire', (b.prev || []).map(esc)) + li('Inutile', (b.stop || []).map(esc))
      + li('Sources', (b.src || []).map(x => /^https:/.test(x[1] || '') ? `<a href="${esc(x[1])}" target="_blank" rel="noreferrer">${esc(x[0])}</a>` : esc(x[0])));
    return h ? `<details class="reperes" ${ouvert ? 'open' : ''}><summary>Repères : orienter, aptitude, MP, conseils, sources</summary><div class="kv">${h}</div></details>` : '';
  };
  function carteExamens() {
    const l = examensDuPoste(); if (!l.length) return '';
    const mot = { attente: x => `prescrit le ${fmt(x.d.p)}, résultat ?`, fait: x => `fait le ${fmt(x.d.f)} : ${x.d.r}${x.du ? `, à refaire le ${fmt(x.du)}` : ''}`, refaire: x => `fait le ${fmt(x.d.f)} : ${x.d.r}, à refaire`, jamais: x => x.tous ? 'à prévoir' : '' };
    const btns = x => `${x.etat === 'attente' ? '' : `<button type="button" class="chip ${C.presc.includes(x.id) ? 'sel' : ''}" aria-pressed="${C.presc.includes(x.id)}" data-c="presc" data-id="${x.id}">${C.presc.includes(x.id) ? 'Prescrit' : 'Prescrire'}</button>`}<button type="button" class="chip" data-c="resultat" data-id="${x.id}">Résultat</button>`;
    const lig = (x, t) => `<div class="gq"><div class="gq-l"><span>${esc(x.nom)} ${mot[x.etat](x) ? `<span class="b ${x.etat === 'fait' ? 'green' : 'amber'}">${esc(mot[x.etat](x))}</span>` : ''}${t ? `<small>${esc(t)}</small>` : ''}</span>${btns(x)}</div></div>`;
    const haut = l.filter(x => x.tous || x.d || C.presc.includes(x.id)), bas = l.filter(x => !haut.includes(x));
    return `<div class="card"><h2><span class="grow">Examens</span></h2>${haut.map(x => lig(x, x.tous ? [x.debut, x.rythme].filter(Boolean).join('. ') : x.blocs.join(', '))).join('') || '<p class="muted" style="margin:0">Aucun examen systématique pour ce poste.</p>'}
      ${bas.length ? `<details class="reperes"><summary>Selon ce que vous trouvez (${bas.length})</summary>${bas.map(x => lig(x, x.cas.map(y => y.pour).join(' · '))).join('')}</details>` : ''}
      <p class="small muted" style="margin:8px 0 0">Prescrit par vous et fait ailleurs : à la charge de l'employeur, sans lui dire lequel (A. 4623-24).</p></div>`;
  }
  function carteMesures() {
    const a = actifs(), v = vision(a), i = imc(), ch = (k, t, ph) => `<label class="f">${t}<input id="cm-${k}" data-m="${k}" inputmode="decimal" value="${esc(C.m[k])}" placeholder="${ph || ''}"></label>`;
    return `<div class="card"><h2>Mesures</h2><div class="mes">${ch('ta', 'Tension', '128/82')}${ch('poids', 'Poids, kg')}${ch('taille', 'Taille, cm')}${ch('od', 'Vision OD /10')}${ch('og', 'Vision OG /10')}${ch('bino', 'Binoculaire /10')}</div><div id="c-mes">${mesHtml(i, v)}</div></div>`;
  }
  const niveauTa = () => { const t = String(C.m.ta || '').replace(/,/g, '.').match(/^\s*(\d+(?:\.\d)?)[\s/\-]+(\d+(?:\.\d)?)/); if (!t) return ''; let s = +t[1], d = +t[2]; if (s < 30) s *= 10; if (d < 20) d *= 10; return s >= 180 || d >= 110 ? 'ta2' : s >= 140 || d >= 90 ? 'ta' : ''; };   // 145/92 ou 14/9
  const mesHtml = (i, v) => [MESURES[niveauTa()], i >= 30 && MESURES.imc.replace('{imc}', String(i).replace('.', ',')), v.ko && `Vision : ${v.ko}. ${MESURES.vision}`].filter(Boolean).map(t => `<div class="bande orange">${esc(t)}</div>`).join('');
  const mesMaj = () => { if ($('#c-mes')) $('#c-mes').innerHTML = mesHtml(imc(), vision(actifs())); };
  const questions = (q, note) => q.length || note ? `<div class="bande grise">${q.length ? '<b>À demander pour finir la fiche</b>' : ''}${q.map(k => `<div class="oui"><span>${esc(k[0])}</span>${b('oui', 'Oui', 'btn sm', `data-k="${esc(k[0])}"`)}${b('non', 'Non', 'btn sm', `data-k="${esc(k[0])}"`)}</div>`).join('')}${note ? `<div class="small" style="margin-top:6px">${esc(note)}</div>` : ''}</div>` : '';
  const choixModele = x => `<p>« ${esc(x.nom)} » ne dit pas le métier. Choisissez le modèle le plus proche, une seule fois pour cette entreprise :</p><label class="f">Modèle<select id="c-modele" data-id="${x.id}"><option value="">Choisir…</option>${optModeles('')}</select></label>${b('ficheVide', 'Remplir une fiche vide', 'btn', `data-id="${x.id}"`)}`;
  function ecartHtml() {
    const x = poste(C.pid), e = ecarts(); if (!x || !C.mod) return '';
    if (!x.conf) return '<p class="small muted" style="margin:10px 0 0">La fiche sera enregistrée pour les prochains salariés dès que vous copierez la trame.</p>';
    return e.length ? `<div class="bande violette"><span>${esc(e.join(', '))} : changé pour ce salarié seulement.</span>${b('majFiche', 'Changer pour tous')}</div>` : vieux(x) ? '<div class="bande orange">Fiche vue il y a plus d\'un an : le poste a-t-il changé ? Copier la trame la confirme.</div>' : '';
  }
  function pense(e) {
    const l = (e.pense || []).map((n, i) => ({ ...n, i })).reverse(), vus = R.penseTout ? l : l.slice(0, 3);
    return `<div class="card"><h2><span class="grow">📝 Pense-bête ${esc(e.nom)}</span>${l.length > 3 ? b('penseTout', R.penseTout ? 'Réduire' : `Voir les ${l.length}`) : ''}</h2>
      ${vus.map(n => `<div class="pb"><span class="small muted">${fmt(n.d)}</span><span>${esc(n.t)}</span><button type="button" class="t-x" data-c="penseX" data-id="${e.id}" data-i="${n.i}" aria-label="Supprimer la note : ${esc(n.t)}">×</button></div>`).join('')}
      <div class="ajout"><input class="fi" id="pb-in" data-id="${e.id}" placeholder="Ce qu'on vous dit sur l'entreprise, puis Entrée" aria-label="Ajouter au pense-bête">${b('pense', 'Ajouter', 'btn', `data-id="${e.id}"`)}</div></div>`;
  }
  function droite() {
    if (!C.pid || !C.mod) return '<div class="card"><p class="muted" style="margin:0">La trame apparaîtra ici dès que le poste sera choisi.</p></div>';
    const L = trame(), T = texte(), ok = !!C.exam && C.exam === signature(L), deja = ok && C.cop === T, a = actifs(), f = D.get(C.dos), r = critereSMR(C.risques);
    if (C.tab === 'synth' && !C.emb) C.tab = 'trame';
    const onglets = [['trame', 'Trame'], ['risques', `Risques à cocher (${C.risques.length})`], ...(C.emb ? [['synth', 'Synthèse']] : [])];
    let c = '';
    if (C.tab === 'trame') {
      const quoi = ['vision', ...a.filter(k => essentiel(k, 'g').length).map(k => (k.t || k.l).toLowerCase())].join(', '), al = [], ex = examensDuPoste().filter(x => (x.etat === 'refaire' || (x.etat === 'jamais' && x.tous)) && !C.presc.includes(x.id)), att = examensDuPoste().filter(x => x.etat === 'attente');
      if (att.length) al.push(`<li><span>Résultat attendu : ${esc(att.map(x => x.nom.toLowerCase()).join(', '))}</span></li>`);
      if (ex.length) al.push(`<li><span>Examens à prévoir : ${esc(ex.map(x => x.nom.toLowerCase()).join(', '))}</span></li>`);
      a.forEach(k => { if (k.inv && !k.de.some(z => C.risques.includes(z))) al.push(`<li><span>Bloc ${esc(k.l)} coché, risque non déclaré</span>${b('ajRisque', 'Ajouter le risque', 'btn sm', `data-k="${k.inv}"`)}</li>`); });
      if (a.some(k => k.id === 'engins') && /^non/i.test(C.p.engins)) al.push("<li><span>Bloc engins ouvert, mais « Conduite d'engins » est à non</span></li>");
      const vides = [C.q.bien === '' && 'bien-être', C.q.stress === '' && 'stress', !C.q.tabac && 'tabagisme', !C.m.ta && 'tension', !C.sal.contrat && 'contrat', !C.p.horaires && 'horaires'].filter(Boolean);
      if (vides.length) al.push(`<li><span class="muted">Encore vide : ${vides.join(', ')}</span></li>`);
      c = (C.libre !== null ? `<textarea class="txt" id="c-libre" spellcheck="false" aria-label="Trame retouchée">${esc(C.libre)}</textarea><p class="small muted">Texte retouché : la colonne de gauche ne le modifie plus. ${b('auto', 'Revenir au texte automatique')}</p>`
        : `<div class="txt" id="c-trame" tabindex="0">${L.map(l => l.e ? `<i class="${ok ? 'ok' : ''}">${esc(l.t)}</i>` : esc(l.t)).join('\n')}</div>`)
        + `<button type="button" class="btn go1 ${deja ? 'fait' : 'pri'}" id="c-copier" data-c="copier">${deja ? '✓ Trame copiée et enregistrée<small>Cliquer pour recopier</small>' : ok ? 'Copier la trame modifiée<small>examen déjà confirmé</small>' : `Examen fait, copier la trame<small>${quoi}</small>`}</button>
        <div class="chips">${b('amen', '🛠️ Aménagement de poste', 'btn')}${C.libre === null ? b('retouche', 'Retoucher le texte', 'btn') : ''}</div>${al.length ? `<ul class="alertes">${al.join('')}</ul>` : ''}`;
    }
    if (C.tab === 'risques') c = listeRisques(C.risques, r, f.cat);
    if (C.tab === 'synth') { const s = synthese(); c = `<div class="txt" tabindex="0">${esc(s[0])}</div>${b('copSynth', 'Copier la synthèse', 'btn pri go1')}<div class="txt" tabindex="0" style="margin-top:12px">${esc(s[1])}</div>${b('copConcl', 'Copier la conclusion SMR / SMO', 'btn go1')}`; }
    return `<div class="card"><div class="tabs">${onglets.map(([k, t]) => `<button type="button" class="tab ${C.tab === k ? 'on' : ''}" data-c="onglet" data-k="${k}">${t}</button>`).join('')}</div>${c}</div>`;
  }
  function listeRisques(codes, r, cat) {
    const cats = [...new Set(Object.values(RISQUES).map(x => x[5]))];
    return `<ul class="risques">${codes.map(k => `<li><span>${esc(libelle(k))}</span><small>${esc(RISQUES[k][5])}</small><button type="button" class="t-x" data-c="retRisque" data-k="${k}" aria-label="Retirer ${esc(libelle(k))}">×</button></li>`).join('') || '<li class="muted">Aucun risque déclaré</li>'}</ul>
      <select class="fi" id="c-risque" aria-label="Ajouter un risque"><option value="">Ajouter un risque…</option>${cats.map(g => `<optgroup label="${esc(g)}">${Object.keys(RISQUES).filter(k => RISQUES[k][5] === g && !codes.includes(k)).map(k => opt(k, libelle(k))).join('')}</optgroup>`).join('')}</select>
      <p class="small"><b>Poste ${r.length ? 'SMR' : 'SMO'}</b> : ${r.length ? esc(r.join(' ; ')) : "aucune exposition de la liste de l'arrêté n° 126 CM"}.</p>
      ${codes.includes('ION') ? "<p class=\"small muted\">RAYONNEMENT IONISANT est marqué SMR dans votre logiciel, mais ne figure pas dans la liste de l'arrêté n° 126 CM.</p>" : ''}
      <p class="small muted">Mêmes libellés que dans votre logiciel, à cocher un par un.${cat ? ` Déclaré ${esc(cat)} dans votre liste.` : ''}</p>`;
  }

  /* ---------- Affichage : salariés ---------- */
  const accueil = () => `<div class="card"><h2>Votre liste de salariés</h2><p>Importez l'export Excel de votre logiciel (salariés, employeur, poste, SMR ou SMO). L'app crée les dossiers, et une fiche de poste par entreprise et par métier, avec ses risques.</p>
    <p class="small muted">Le fichier est lu sur ce PC. Les dossiers sont chiffrés dans la base de l'application.</p>${b('liste', '📥 Importer ma liste', 'btn pri')}</div>`;
  const texteSal = f => norm([f.nom, f.nais, f.dn, f.entId && entName(f.entId), poste(f.posteId)?.nom].filter(Boolean).join(' '));
  function filtrerSalaries() {
    const mots = norm(F.sal.q).split(/\s+/).filter(Boolean), k = F.sal.f;
    const am = k === 'amen' ? new Set([...D.keys()].filter(id => amenagements(id).some(a => a.etat !== 'termine'))) : null;
    return [...D].filter(([id, f]) => (k === 'tous' || (k === 'amen' ? am.has(id) : k === 'vus' ? f.vus?.length : f.cat === k)) && (!mots.length || (t => mots.every(m => t.includes(m)))(texteSal(f)))).sort((a, b) => a[1].nom.localeCompare(b[1].nom, 'fr'));
  }
  const tableSalaries = (l, sansEnt) => `<div class="card tab-c"><table><thead><tr><th>Salarié</th>${sansEnt ? '' : '<th>Entreprise</th>'}<th>Poste</th><th>Déclaré</th><th>Dernière visite</th></tr></thead><tbody>${l.map(([id, f]) => `<tr><td><button type="button" class="link" data-c="dossier" data-id="${id}">${esc(f.nom)}</button>${amenagements(id).some(a => a.etat !== 'termine') ? ' <span title="Aménagement en cours">🛠️</span>' : ''}</td>${sansEnt ? '' : `<td>${f.entId ? `<button type="button" class="entchip" data-act="ent" data-id="${f.entId}"><i style="background:${entColor(f.entId)}"></i>${esc(entName(f.entId))}</button>` : ''}</td>`}<td>${esc(poste(f.posteId)?.nom || '')}</td><td>${f.cat ? badge(f.cat) : ''}</td><td>${f.vus?.length ? fmt(f.vus.at(-1).d) : '<span class="muted">jamais ici</span>'}</td></tr>`).join('')}</tbody></table>${l.length ? '' : '<div class="empty">Aucun salarié.</div>'}</div>`;
  const filtre = (cle, k, t) => `<button type="button" class="chip ${F[cle].f === k ? 'sel' : ''}" data-c="filtre" data-cle="${cle}" data-k="${k}">${t}</button>`;
  function pageSalaries() {
    if (bloque) return `<div class="head"><h1 class="grow">Salariés</h1></div>${ouvert()}`;
    if (!D.size) return `<div class="head"><h1 class="grow">Salariés</h1></div>${accueil()}`;
    const l = filtrerSalaries();
    return `<div class="head"><div class="grow"><h1>Salariés</h1><div class="sub">${D.size.toLocaleString('fr-FR')} dossiers</div></div>${b('nouveauSal', '＋ Salarié', 'btn')}${b('liste', '📥 Importer ma liste', 'btn')}</div>
      <input class="fi" id="f-sal" data-filtre="sal" value="${esc(F.sal.q)}" placeholder="Nom, DN, entreprise ou poste" aria-label="Chercher un salarié">
      <div class="chips" style="margin:10px 0">${filtre('sal', 'tous', 'Tous')}${filtre('sal', 'SMR', 'SMR')}${filtre('sal', 'SMO', 'SMO')}${filtre('sal', 'amen', '🛠️ Aménagement en cours')}${filtre('sal', 'vus', 'Déjà vus ici')}</div>
      ${tableSalaries(l.slice(0, 200))}${l.length > 200 ? `<p class="small muted">200 affichés sur ${l.length.toLocaleString('fr-FR')} : précisez la recherche.</p>` : ''}`;
  }
  function pageDossier() {
    const f = D.get(R.dos); if (!f) return pageSalaries();
    const x = poste(f.posteId), l = V.get(R.dos), k = (t, v) => v ? `<div class="k">${t}</div><div>${v}</div>` : '';
    return `<div class="head"><div class="grow"><h1>${esc(f.nom)}</h1><div class="sub">${[f.dn && 'DN ' + esc(f.dn), f.ne && `né(e) le ${fmt(f.ne)}${age(f.ne) ? ` (${age(f.ne)} ans)` : ''}`].filter(Boolean).join(' · ')}</div></div>
        ${b('visite', '🩺 Nouvelle visite', 'btn pri', `data-id="${R.dos}"`)}${b('modSal', 'Modifier', 'btn', `data-id="${R.dos}"`)}</div>
      <div class="card"><div class="kv">${k('Entreprise', f.entId ? `<button type="button" class="link" data-act="ent" data-id="${f.entId}">${esc(entName(f.entId))}</button>` : '')}${k('Poste', x ? `<button type="button" class="link" data-c="poste" data-id="${x.id}">${esc(x.nom)}</button> ${lire(x).mod || x.conf ? badge(suivi(lire(x).risques)) : ''}` : '')}${k('Déclaré', f.cat && badge(f.cat))}${k('Contrat', esc([f.contrat, f.embauche && 'depuis ' + depuisTxt(f.embauche)].filter(Boolean).join(' ')))}${k('Nom de naissance', esc(f.nais || ''))}</div></div>
      ${amenagements(R.dos).map(a => `<div class="card"><h2><span class="grow">🛠️ Aménagement</span><span class="b ${ETATS[a.etat]?.c || 'grey'}">${ETATS[a.etat]?.l || ''}</span><button type="button" class="btn sm" data-act="openAm" data-id="${a.id}">Ouvrir</button></h2>${esc(a.amenagement)}<div class="small muted">Préconisé le ${fmt(a.debut)}${a.prochaine ? ', à vérifier le ' + fmt(a.prochaine) : ''}</div></div>`).join('')}
      ${f.ex?.length ? `<div class="card"><h2>Examens</h2>${f.ex.slice().reverse().map(x => `<div class="gq"><div class="gq-l"><span>${esc(EXAMENS[x.id]?.nom || x.id)}<small>${x.f ? `${fmt(x.f)} : ${esc(x.r)}` : `prescrit le ${fmt(x.p)}`}</small></span>${x.f ? '' : `<button type="button" class="chip" data-c="resultat" data-id="${x.id}">Résultat</button>`}</div></div>`).join('')}</div>` : ''}
      <div class="card"><h2>Visites</h2>${!l ? '<p class="muted">Lecture…</p>' : l.length ? l.slice().reverse().map((v, i) => `<details class="visite" ${i ? '' : 'open'}><summary>${fmt(v.d)}${v.t ? ' · ' + esc(v.t) : ''}</summary><pre>${esc(v.tr || 'Pas de trame.')}</pre></details>`).join('') : '<p class="muted">Aucune visite enregistrée ici.</p>'}</div>`;
  }
  function salForm(id) {
    const f = id ? D.get(id) : { nom: '', vus: [], ec: {}, q: {} };
    openDlg(`<h3>${id ? 'Modifier le dossier' : 'Nouveau salarié'}</h3><div class="row2"><label class="f">Nom et prénom<input name="nom" required value="${esc(f.nom)}"></label><label class="f">Nom de naissance<input name="nais" value="${esc(f.nais)}"></label>
      <label class="f">N° DN<input name="dn" inputmode="numeric" value="${esc(f.dn)}"></label><label class="f">Date de naissance<input type="date" name="ne" value="${esc(f.ne)}"></label>
      <label class="f">Entreprise<select name="entId"><option value="">—</option>${S.entreprises.slice().sort((p, q) => p.nom.localeCompare(q.nom, 'fr')).map(y => opt(y.id, y.nom, y.id === f.entId)).join('')}</select></label><label class="f">Poste<input name="poste" value="${esc(poste(f.posteId)?.nom)}"><span class="hint">Un poste nouveau crée sa fiche.</span></label>
      <label class="f">Contrat<input name="contrat" value="${esc(f.contrat)}"></label><label class="f">Embauché le<input type="date" name="embauche" value="${esc(f.embauche)}"></label></div>
      <label class="f">Suivi déclaré<select name="cat">${['', 'SMR', 'SMO'].map(k => opt(k, k || '—', k === (f.cat || ''))).join('')}</select></label>${actionsHtml(!!id)}`,
      async fd => {
        const o = Object.fromEntries(fd), p = o.poste.trim(); delete o.poste;
        Object.keys(o).forEach(k => { o[k] = o[k].trim(); });
        const n = id || uid(), g = { ...f, ...o };
        g.posteId = p && o.entId ? (posteDe(o.entId, p) || creerPoste(o.entId, p)).id : ''; if (g.posteId !== f.posteId) g.ec = {};
        D.set(n, g); if (!id) V.set(n, []); save(); await envoyer(n, !id); R.dos = n; R.page = 'dossier'; if (C?.dos === n) chargerPoste(g.ec);
      }, form => bindDel(form, async () => { await api('DELETE', '/api/dossiers/' + id); D.delete(id); V.delete(id); if (C?.dos === id) C = null; R.page = 'salaries'; }));
  }

  /* ---------- Affichage : fiches de poste ---------- */
  function pagePostes() {
    const n = compter(), q = norm(F.pos.q).split(/\s+/).filter(Boolean), k = F.pos.f;
    if (k === 'modeles') return entetePostes() + pageModeles();
    if (k === 'blocs') return entetePostes() + pageBlocs();
    let l = S.postes.map(x => { const r = lire(x); return { x, r, c: n(x.id), s: r.mod || x.conf ? suivi(r.risques) : '' }; });
    const ecart = y => y.s && y.c[y.s === 'SMR' ? 'SMO' : 'SMR'] > 0;
    l = l.filter(y => (k === 'tous' || (k === 'aconf' ? !y.x.conf && y.s : k === 'conf' ? y.x.conf : k === 'sans' ? !y.s : ecart(y))) && (!q.length || (t => q.every(m => t.includes(m)))(norm(y.x.nom + ' ' + entName(y.x.entId) + ' ' + (y.r.mod?.nom || ''))))).sort((a, b) => b.c.n - a.c.n || a.x.nom.localeCompare(b.x.nom, 'fr'));
    return entetePostes() + `<div class="card tab-c"><table><thead><tr><th>Poste</th><th>Entreprise</th><th>Salariés</th><th>Suivi</th><th>Déclaré</th><th>Risques</th><th>Fiche</th></tr></thead><tbody>${l.slice(0, 200).map(y => `<tr><td><button type="button" class="link" data-c="poste" data-id="${y.x.id}">${esc(y.x.nom)}</button></td><td>${esc(entName(y.x.entId))}</td><td>${y.c.n}</td><td>${y.s ? badge(y.s) : ''}</td><td class="small ${ecart(y) ? 'differe' : 'muted'}">${[y.c.SMR && y.c.SMR + ' SMR', y.c.SMO && y.c.SMO + ' SMO'].filter(Boolean).join(', ')}</td><td class="small">${esc(court(y.r.risques))}</td><td>${y.x.conf ? `<span class="b ${vieux(y.x) ? 'amber' : 'green'}">${fmt(y.x.conf)}</span>` : y.s ? '<span class="b grey">à confirmer</span>' : '<span class="b amber">métier ?</span>'}</td></tr>`).join('')}</tbody></table>${l.length ? '' : '<div class="empty">Aucune fiche.</div>'}</div>${l.length > 200 ? `<p class="small muted">200 affichées sur ${l.length.toLocaleString('fr-FR')} : précisez la recherche.</p>` : ''}`;
  }
  const entetePostes = () => `<div class="head"><div class="grow"><h1>Fiches de poste</h1><div class="sub">${S.postes.length.toLocaleString('fr-FR')} fiches, une par entreprise et par poste. Aucune donnée de santé ni nom de salarié.</div></div></div>
    <input class="fi" id="f-pos" data-filtre="pos" value="${esc(F.pos.q)}" placeholder="Poste, métier ou entreprise" aria-label="Chercher une fiche">
    <div class="chips" style="margin:10px 0">${filtre('pos', 'tous', 'Toutes')}${filtre('pos', 'aconf', 'À confirmer')}${filtre('pos', 'conf', 'Confirmées')}${filtre('pos', 'ecart', 'Écart SMR / SMO')}${filtre('pos', 'sans', 'Métier à préciser')}${filtre('pos', 'modeles', `📚 ${METIERS.length} modèles`)}${filtre('pos', 'blocs', `🩺 Blocs d'examen`)}</div>`;
  function pageModeles() {
    const q = norm(F.pos.q).split(/\s+/).filter(Boolean), l = METIERS.filter(m => q.every(x => norm(m.nom + ' ' + m.sect).includes(x)));
    return `<div class="card">${[...new Set(l.map(m => m.sect))].map(g => `<div class="sec" style="margin-top:10px">${esc(g)}</div>${l.filter(m => m.sect === g).map(m => `<details class="modele"><summary><b>${esc(m.nom)}</b>${badge(suivi(m.risques))}<span class="small muted">${esc(court(m.risques))}</span></summary>${contenuPoste({ p: { ...VIDE, ...m.p }, risques: m.risques, q: m.q, note: m.note, conseils: m.conseils })}${m.ref ? `<p class="small muted">Thésaurus Présanse : ordonnance n° ${m.ref[0]}, expositions (MEEP) n° ${m.ref[1]}, tâches (METAP) n° ${m.ref[2]}. Métier identique ou le plus proche.</p>` : ''}</details>`).join('')}`).join('') || '<div class="empty">Aucun modèle.</div>'}</div>`;
  }
  const contenuPoste = r => `<div class="kv" style="margin:10px 0">${CH.map(([k, t]) => r.p[k] ? `<div class="k">${t}</div><div>${esc(r.p[k])}</div>` : '').join('')}<div class="k">Risques à cocher</div><div>${esc(r.risques.map(libelle).join(', ')) || '—'}</div>${critereSMR(r.risques).length ? `<div class="k">SMR</div><div>${esc(critereSMR(r.risques).join(' ; '))}</div>` : ''}${r.q?.length ? `<div class="k">À demander</div><div>${esc(r.q.map(x => x[0]).join(' '))}</div>` : ''}${r.note ? `<div class="k">À savoir</div><div>${esc(r.note)}</div>` : ''}
    <div class="k">Conseils au salarié</div><div>${conseilsDe(r.risques, r.conseils).map(t => esc(maj1(t))).join('<br>') || '—'}</div><div class="k">Actions de l'employeur</div><div>${actionsDe(r.risques).map(t => esc(maj1(t))).join('<br>') || '—'}</div></div>`;
  function pagePoste() {
    const x = poste(R.poste); if (!x) return pagePostes();
    const l = lire(x), c = compter()(x.id), s = suivi(l.risques);
    return `<div class="head"><div class="grow"><h1>${esc(x.nom)}</h1><div class="sub"><button type="button" class="link" data-act="ent" data-id="${x.entId}">${esc(entName(x.entId))}</button> · ${c.n} salarié${c.n > 1 ? 's' : ''}${c.SMR || c.SMO ? ` (déclarés : ${[c.SMR && c.SMR + ' SMR', c.SMO && c.SMO + ' SMO'].filter(Boolean).join(', ')})` : ''}</div></div>${b('modPoste', 'Renommer, changer de modèle', 'btn', `data-id="${x.id}"`)}</div>
      ${!l.mod && !x.conf && !x.p ? `<div class="card">${choixModele(x)}</div>` : `<div class="cols"><div class="card"><h2><span class="grow">Le poste</span>${badge(s)}${x.conf ? `<span class="b ${vieux(x) ? 'amber' : 'green'}">Confirmée le ${fmt(x.conf)}</span>` : '<span class="b amber">À confirmer</span>'}</h2>
        ${questions(l.q, l.note)}<div class="row2">${CH.map(([k, t, w]) => `<label class="f ${w ? 'large' : ''}">${t}${w ? `<textarea id="fp-${k}" data-fp="${k}" rows="2">${esc(l.p[k])}</textarea>` : `<input id="fp-${k}" data-fp="${k}" value="${esc(l.p[k])}">`}</label>`).join('')}</div>${b('confirmer', x.conf ? 'Confirmer à la date du jour' : 'Confirmer la fiche', 'btn pri', `data-id="${x.id}"`)}</div>
      <div><div class="card"><h2>Risques à cocher</h2>${listeRisques(l.risques, critereSMR(l.risques), '')}</div>
        <div class="card"><h2>Conseils au salarié</h2>${conseilsDe(l.risques, l.conseils).map(t => `<div class="point">${esc(maj1(t))}</div>`).join('') || '<div class="empty">—</div>'}</div>
        <div class="card"><h2><span class="grow">Actions attendues de l'employeur</span>${b('copActions', 'Copier', 'btn sm', `data-id="${x.id}"`)}</h2>${actionsDe(l.risques).map(t => `<div class="point">${esc(maj1(t))}</div>`).join('') || '<div class="empty">—</div>'}</div></div></div>`}`;
  }
  function posteForm(id) {
    const x = poste(id);
    openDlg(`<h3>Fiche de poste</h3><label class="f">Nom du poste<input name="nom" required value="${esc(x.nom)}"></label><label class="f">Modèle de métier<select name="mod"><option value="">Aucun</option>${optModeles(x.mod)}</select><span class="hint">Changer de modèle remplace les tâches, les risques et les questions de cette fiche.</span></label>${actionsHtml(!compter()(id).n)}`,
      fd => { x.nom = fd.get('nom').trim(); if (fd.get('mod') !== x.mod) { x.mod = fd.get('mod'); ['p', 'risques', 'rep', 'blocs'].forEach(k => delete x[k]); x.conf = ''; } save(); if (C?.pid === id) chargerPoste(); },
      form => bindDel(form, () => { S.postes = S.postes.filter(y => y.id !== id); save(); R.page = 'postes'; }));
  }
  /* Onglet d'une entreprise : pense-bête, postes, salariés */
  function ongletEnt(e) {
    const l = [...D].filter(([, f]) => f.entId === e.id).sort((a, b) => a[1].nom.localeCompare(b[1].nom, 'fr')), n = compter(), ps = S.postes.filter(x => x.entId === e.id).sort((a, b) => n(b.id).n - n(a.id).n);
    return `${pense(e)}${ps.length ? `<div class="sec">Postes <span class="muted small">${ps.length}</span></div><div class="card tab-c"><table><tbody>${ps.map(x => { const r = lire(x), s = r.mod || x.conf ? suivi(r.risques) : ''; return `<tr><td><button type="button" class="link" data-c="poste" data-id="${x.id}">${esc(x.nom)}</button></td><td>${n(x.id).n}</td><td>${s ? badge(s) : ''}</td><td class="small">${esc(court(r.risques))}</td></tr>`; }).join('')}</tbody></table></div>` : ''}
      <div class="sec">Salariés <span class="muted small">${l.length}</span></div>${tableSalaries(l.slice(0, 300), true)}${l.length > 300 ? `<p class="small muted">300 affichés sur ${l.length} : passez par la page Salariés pour chercher.</p>` : ''}`;
  }
  const nbSalaries = entId => { let n = 0; D.forEach(f => { if (f.entId === entId) n++; }); return n; };

  /* ---------- Import de la liste Excel des salariés ---------- */
  function dateExcel(v) {
    v = String(v || '').trim(); let m, d = '';
    if ((m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) d = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    else if ((m = v.match(/^(\d{4})-(\d\d)-(\d\d)/))) d = m[0];
    else if (/^\d+(\.\d+)?$/.test(v) && +v > 366 && +v < 80000) d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 864e5).toISOString().slice(0, 10);
    const a = +d.slice(0, 4); return a >= 1920 && a <= new Date().getFullYear() + 1 ? d : '';
  }
  function lignesListe(lignes) {
    const sa = x => norm(x).replace(/[^a-z0-9]+/g, ' ').trim();
    const i = lignes.findIndex(l => l.some(c => /^nom prenom/.test(sa(c))) && l.some(c => /^employeur/.test(sa(c))));
    if (i < 0) throw new Error('colonnes « Nom/prénom du salarié » et « Employeur » introuvables : est-ce bien la liste des salariés ?');
    const t = lignes[i].map(sa), col = re => t.findIndex(x => re.test(x));
    const K = { ext: col(/^id salarie/), nom: col(/^nom prenom/), nais: col(/^nom de naissance/), ne: col(/^date (de )?naissance/), dn: col(/dn/), code: col(/^n employeur/), emp: col(/^employeur/), emb: col(/^date (d )?embauche/), poste: col(/^poste/), ct: col(/^type de contrat/), cat: col(/^categorie/) };
    return lignes.slice(i + 1).map(l => Object.fromEntries(Object.entries(K).map(([k, j]) => [k, j < 0 ? '' : (l[j] || '').trim()]))).filter(l => l.nom);
  }
  function choisirListe() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.xlsx'; inp.multiple = true; inp.id = 'liste-xlsx';
    inp.onchange = async () => {
      try { const l = []; for (const f of inp.files) l.push(...lignesListe(await lireXlsx(f))); if (l.length) importForm2(l); else toast('Aucun salarié dans ce fichier.', true); }
      catch (e) { console.error(e); toast('Fichier illisible : ' + e.message, true); }
    };
    document.body.append(inp); inp.style.display = 'none'; inp.click(); setTimeout(() => inp.remove(), 6e4);
  }
  function importForm2(l) {
    const emp = new Map();
    l.forEach(x => { const k = x.code || normEmp(x.emp); if (!emp.has(k)) emp.set(k, { code: x.code, nom: x.emp, n: 0, id: guessEnt({ employeurCode: x.code, employeur: x.emp }) || '' }); emp.get(k).n++; });
    const E = [...emp.values()].sort((a, b) => b.n - a.n), nv = E.filter(e => !e.id), intit = new Set(l.map(x => x.poste)), rec = l.filter(x => trouveMetier(x.poste)).length;
    const ents = S.entreprises.slice().sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
    openDlg(`<h3>📥 Importer ma liste</h3><div class="acte-info"><b>${l.length.toLocaleString('fr-FR')} salariés</b>, ${E.length} entreprises (${E.length - nv.length} déjà connues, ${nv.length} nouvelles)<br>${intit.size} intitulés de poste : le métier est reconnu pour ${Math.round(100 * rec / l.length)} % des salariés, les autres seront à préciser au fur et à mesure.</div>
      ${nv.length ? `<div class="f">Entreprises non reconnues <span class="hint">à créer, ou à rattacher à une entreprise existante</span></div><div class="adh-wrap" style="max-height:38vh"><table class="adh"><tbody>${nv.map((e, i) => `<tr><td>${esc(e.nom)}</td><td>${e.n}</td><td><select data-emp="${i}">${opt('', '＋ Créer', true)}${ents.map(y => opt(y.id, y.nom)).join('')}</select></td></tr>`).join('')}</tbody></table></div>` : ''}
      <p class="small muted">Le fichier est lu sur ce PC et rien n'est envoyé sur internet. Un salarié déjà présent est mis à jour : ses visites et ses aménagements ne bougent pas. Personne n'est supprimé.</p>
      <div class="actions"><span class="grow"></span><button type="button" class="btn" data-close>Annuler</button><button class="btn pri">Importer</button></div>`,
      async (fd, form) => {
        form.querySelectorAll('[data-emp]').forEach(s => { nv[+s.dataset.emp].id = s.value; });
        const r = await importer(l, emp);
        setTimeout(() => { toast(`✓ ${r.neufs.toLocaleString('fr-FR')} dossiers créés, ${r.maj.toLocaleString('fr-FR')} mis à jour${r.dnDouble ? `. ${r.dnDouble} n° DN porté${r.dnDouble > 1 ? 's' : ''} par deux personnes différentes : dossiers gardés séparés` : ''}`); if (r.neufs) montrerCle(true); }, 50);
        R.page = 'postes'; F.pos.f = 'tous';
      }, null, true);
  }
  async function importer(l, emp) {
    S.settings.employeurs = S.settings.employeurs || {};
    const avantE = S.entreprises.length, avantP = S.postes.length;
    for (const e of emp.values()) {
      if (!e.id) e.id = nouvelleEntreprise(e.nom, e.code).id;
      if (e.code) S.settings.employeurs['code:' + e.code] = e.id; if (e.nom) S.settings.employeurs['nom:' + normEmp(e.nom)] = e.id;
    }
    const parExt = new Map(), parDn = new Map(), lot = new Map(), ajDn = (k, id) => { if (!parDn.has(k)) parDn.set(k, []); if (!parDn.get(k).includes(id)) parDn.get(k).push(id); }, lu = id => lot.get(id) || D.get(id); D.forEach((f, id) => { if (f.ext) parExt.set(f.ext, id); if (dnCle(f.dn)) ajDn(dnCle(f.dn), id); });
    const index = new Map(S.postes.flatMap(x => x.cles.map(c => [x.entId + '|' + c, x]))); let neufs = 0, maj = 0, dnDouble = 0;
    for (const x of l) {
      const entId = emp.get(x.code || normEmp(x.emp)).id, dn = /\d{5}/.test(x.dn) ? x.dn.replace(/\D/g, '') : '';
      const memes = parDn.get(dnCle(dn)) || []; let id = parExt.get(x.ext) || memes.find(i => memePersonne(lu(i), { nom: x.nom, nais: x.nais, ne: dateExcel(x.ne) }));
      if (!id && memes.length) dnDouble++; const f = id ? { ...lu(id) } : { vus: [], ec: {}, q: {} };
      if (id) maj++; else { id = uid() + neufs.toString(36); neufs++; }
      const k = entId + '|' + cleIntitule(x.poste); if (x.poste && !index.has(k)) index.set(k, creerPoste(entId, x.poste));
      const p = x.poste ? index.get(k).id : ''; if (f.posteId !== p) f.ec = {};
      Object.assign(f, { ext: x.ext, nom: x.nom.replace(/\s+/g, ' '), nais: x.nais, dn: dn || f.dn || '', ne: dateExcel(x.ne) || f.ne || '', entId, posteId: p, intitule: x.poste, contrat: contratCourt(x.ct), embauche: dateExcel(x.emb), cat: /^SM[RO]$/i.test(x.cat) ? x.cat.toUpperCase() : f.cat || '' });
      if (x.ext) parExt.set(x.ext, id); if (dnCle(dn)) ajDn(dnCle(dn), id); lot.set(id, f);
    }
    try { await api('POST', '/api/dossiers', JSON.stringify([...lot].map(([id, fiche]) => ({ id, fiche }))), { 'Content-Type': 'application/json' }); }
    catch (e) { S.entreprises.length = avantE; S.postes.length = avantP; throw e; }   // rien n'est gardé à moitié
    lot.forEach((f, id) => D.set(id, f)); save(); return { neufs, maj, dnDouble };
  }
  async function montrerCle(apresImport) {
    let r; try { r = await (await api('GET', '/api/cle')).json(); } catch (e) { toast(e.message, true); return; }
    if (!r.existe) { toast('Aucun dossier pour le moment : la clé sera créée au premier import.'); return; }
    openDlg(`<h3>🔑 Clé de secours des dossiers</h3><p>${apresImport ? 'Vos dossiers sont chiffrés sur ce PC. ' : ''}<b>Gardez cette clé hors de ce PC</b> (coffre, gestionnaire de mots de passe). Sans elle, les dossiers sont perdus si vous changez de PC ou si Windows est réinstallé.</p>
      <div class="cle">${esc(r.secours)}</div><p class="small muted">Vous n'avez pas à la saisir au quotidien. Vous la retrouverez dans les Réglages. Ne l'envoyez à personne, ni par mail ni dans une conversation.</p>
      <div class="actions"><button type="button" class="btn" data-c="copCle" data-k="${esc(r.secours)}">Copier</button><button type="button" class="btn" data-c="imprCle">Imprimer</button><span class="grow"></span><button class="btn pri">C'est noté</button></div>`);
  }
  const reglages = () => !actif() ? '' : `<div class="card"><h2>Dossiers des salariés</h2><p>${D.size.toLocaleString('fr-FR')} dossiers, chiffrés dans la base de ce PC. Ils sont dans la sauvegarde complète, mais pas dans l'export .json.</p>${b('cle', '🔑 Voir ma clé de secours', 'btn pri')} ${b('liste', '📥 Importer ma liste', 'btn')}</div>`;

  /* ---------- Aménagement en fin de visite ---------- */
  function amenForm() {
    const f = D.get(C.dos), s = S.settings; if (!f.entId) { toast("Choisissez d'abord l'entreprise.", true); return; }
    openDlg(`<h3>🛠️ Aménagement de poste</h3><div class="acte-info"><b>${esc(f.nom)}</b> · ${esc(poste(C.pid)?.nom || '')} · ${esc(entName(f.entId))}</div>
      <label class="f">Aménagement préconisé <span class="hint">(apparaît dans la timeline de l'entreprise)</span><textarea name="amenagement" required rows="3">${esc(C.q.concl)}</textarea></label>
      <div class="f medbox">🔒 Contexte médical <span class="hint">(reste dans la fiche aménagement)</span><textarea name="contexte" rows="2" spellcheck="false"></textarea></div>
      <div class="row2"><label class="f">Prochaine vérification<input type="date" name="prochaine" value="${addMonths(today(), s.delaiPremier)}"></label><label class="f">Fin prévue, si temporaire<input type="date" name="finTemp"></label></div>
      <div class="chips" style="margin:0 0 12px">${[1, 3, 6, 12].map(n => `<button type="button" class="chip" data-mois="${n}">${n} mois</button>`).join('')}</div>
      <div class="actions"><span class="grow"></span><button type="button" class="btn" data-close>Annuler</button><button class="btn pri">Enregistrer</button></div>`,
      fd => {
        const o = Object.fromEntries(fd), n = { id: uid(), entId: f.entId, dosId: C.dos, salarie: f.nom, poste: poste(C.pid)?.nom || '', amenagement: o.amenagement.trim(), contexte: o.contexte.trim(), debut: today(), finTemp: o.finTemp, prochaine: o.prochaine, etat: 'verifier', historique: [] };
        S.amenagements.push(n); addEvent({ entId: f.entId, date: today(), type: 'amen', titre: `Aménagement préconisé — ${n.salarie}${n.poste ? ' (' + n.poste + ')' : ''}`, texte: n.amenagement, amId: n.id });
        if (!C.q.concl) C.q.concl = n.amenagement; save(); toast('Aménagement enregistré, à vérifier le ' + fmt(n.prochaine));
      }, form => form.querySelectorAll('[data-mois]').forEach(x => { x.onclick = () => { form.prochaine.value = addMonths(today(), +x.dataset.mois); }; }));
  }

  /* ---------- Questionnaire papier : une page, sans aucun nom imprimé ---------- */
  function imprimerPapier() {
    const d = document.createElement('div'); d.id = 'papier';
    d.innerHTML = `<h1>${esc(PAPIER.titre)}</h1><p class="p-intro">${esc(PAPIER.intro)}</p><p class="p-nom">Nom et prénom : <i></i> Date : <i class="court"></i> Poste : <i></i></p>${PAPIER.parties.map(p => `<section><h2>${esc(p.titre)}</h2>${p.aide ? `<p>${esc(p.aide)}</p>` : ''}${p.questions.map(q => `<div class="p-q"><span>${esc(q[0])}</span><span class="p-r">${q[1].map(x => `<label><b></b>${esc(x)}</label>`).join(' ')}</span></div>`).join('')}</section>`).join('')}<p class="p-autre">${esc(PAPIER.autre)} <i></i></p><p class="p-bas">${esc(PAPIER.bas)}</p>`;
    document.body.append(d); document.body.classList.add('impr-papier'); print(); document.body.classList.remove('impr-papier'); d.remove();
  }
  const pageLire = () => `<details class="card bloc-p"><summary><b>📄 Questionnaire papier</b><span class="small muted">à remplir en salle d'attente, embauche et SMR</span></summary><p class="idee">${esc(PAPIER.usage)}</p><div class="kv">${PAPIER.lire.map(x => `<div class="k">${esc(x[0])}</div><div>${esc(x[1])}</div>`).join('')}</div><p>${b('papier', '🖨️ Imprimer la page', 'btn pri')}</p></details>`;

  /* ---------- Blocs d'examen : lecture et modification ---------- */
  function pageBlocs() {
    const retires = BLOCS.filter(z => S.settings.blocs?.[z.id]?.retire);
    return `<div class="chips" style="margin:0 0 12px">${b('blocMod', '＋ Nouveau bloc', 'btn')}${retires.map(z => b('blocRet', 'Remettre ' + esc(z.l), 'btn', `data-id="${z.id}"`)).join('')}</div>${pageLire()}${blocs().map(z => `<details class="card bloc-p"><summary><b>${esc(z.l)}</b>${z.perso || z.neuf ? '<span class="b vio">modifié par vous</span>' : ''}<span class="small muted">${esc(court(z.de || []))}</span></summary>
      <p class="idee">${esc(z.idee || '')}</p>${tabBloc('Questions', z.q)}${tabBloc("À l'examen", z.g)}${reperes(z, true)}${b('blocMod', 'Modifier ce bloc', 'btn', `data-id="${z.id}"`)}</details>`).join('')}`;
  }
  const tabBloc = (t, l) => l?.length ? `<div class="tab-c" style="padding:0"><table><thead><tr><th style="width:38%">${t}</th><th>Normal, dans la trame</th><th>Si anormal</th></tr></thead><tbody>${l.map(x => `<tr><td>${esc(x.q)}${x.c ? `<div class="small muted">${esc(x.c)}</div>` : ''}</td><td>${esc(x.non)}</td><td>${esc(x.alors || '')}</td></tr>`).join('')}</tbody></table></div>` : '';
  function blocForm(id) {
    const z = id ? bloc(id) : { l: '', de: [], q: [], g: [] }, base = BLOCS.some(x => x.id === id), lig = (k, x = { p: 1 }, i = '') => `<div class="edl" data-l="${k}" data-i="${i}">${[['q', k === 'g' ? 'Geste' : 'Question'], ['non', 'Texte si normal'], ['oui', 'Texte si anormal'], ['alors', 'Que faire si anormal']].map(([c, t]) => `<textarea data-e="${c}" rows="2" placeholder="${t}" aria-label="${t}">${esc(x[c])}</textarea>`).join('')}<button type="button" class="t-x" data-sup aria-label="Retirer cette ligne">×</button><label class="small muted"><input type="checkbox" data-p ${x.p || z.plein ? 'checked' : ''}> montrer d'abord</label></div>`;
    openDlg(`<h3>${id ? 'Modifier le bloc' : 'Nouveau bloc'}</h3><label class="f">Nom<input name="l" required value="${esc(z.l)}"></label><label class="f">S'affiche si le poste a un de ces risques <span class="hint">(Ctrl+clic pour plusieurs ; aucun : à cocher à la main)</span><select name="de" multiple size="6">${Object.keys(RISQUES).map(k => opt(k, libelle(k), z.de?.includes(k))).join('')}</select></label>
      <div class="f">Questions</div><div data-z="q">${(z.q || []).map((x, i) => lig('q', x, i)).join('')}</div><button type="button" class="btn sm" data-aj="q">＋ Question</button>
      <div class="f" style="margin-top:14px">À l'examen</div><div data-z="g">${(z.g || []).map((x, i) => lig('g', x, i)).join('')}</div><button type="button" class="btn sm" data-aj="g">＋ Geste</button>
      <div class="actions" style="margin-top:16px">${id ? '<button type="button" class="btn danger" data-ret>Retirer ce bloc</button>' : ''}${base && z.perso ? '<button type="button" class="btn" data-orig>Revenir à l\'original</button>' : ''}<span class="grow"></span><button type="button" class="btn" data-close>Annuler</button><button class="btn pri">Enregistrer</button></div>`,
      (fd, form) => {
        const lire1 = k => [...form.querySelectorAll(`[data-l="${k}"]`)].map((d, i) => { const o = {}; d.querySelectorAll('[data-e]').forEach(t => { o[t.dataset.e] = t.value.trim(); }); const av = d.dataset.i === '' ? {} : { ...z[k][+d.dataset.i] }; delete av.p; if (d.querySelector('[data-p]').checked) o.p = 1; return { ...av, ...o }; }).filter(o => o.q);
        const o = { l: fd.get('l').trim(), de: fd.getAll('de'), q: lire1('q'), g: lire1('g') }, n = id || 'p' + uid(); S.settings.blocs = S.settings.blocs || {};
        S.settings.blocs[n] = base ? { ...o, plein: 0 } : { ...o, id: n, neuf: true }; save();
      }, form => {
        const bind = () => form.querySelectorAll('[data-sup]').forEach(x => { x.onclick = () => x.closest('.edl').remove(); }); bind();
        form.querySelectorAll('[data-aj]').forEach(x => { x.onclick = () => { form.querySelector(`[data-z="${x.dataset.aj}"]`).insertAdjacentHTML('beforeend', lig(x.dataset.aj)); bind(); }; });
        const fin = f => () => { f(); save(); dlg.close(); render(); };
        const re = form.querySelector('[data-ret]'); if (re) re.onclick = fin(() => { S.settings.blocs = S.settings.blocs || {}; if (base) S.settings.blocs[id] = { retire: true }; else delete S.settings.blocs[id]; });
        const og = form.querySelector('[data-orig]'); if (og) og.onclick = fin(() => { delete S.settings.blocs[id]; });
      }, true);
  }

  /* ---------- Actions ---------- */
  const cible = () => R.page === 'poste' ? poste(R.poste) : null;   // fiche modifiée directement, hors consultation
  const risquesDe = () => { const x = cible(); if (!x) return C.risques; x.risques = lire(x).risques; return x.risques; };
  function repondre(k, oui) {
    const x = cible() || poste(C.pid), q = metier(x.mod).q.find(z => z[0] === k); x.rep = [...(x.rep || []), k];
    const rs = risquesDe(), p = cible() ? (x.p = { ...(x.p || {}) }) : C.p, avantP = cible() ? lire(x).p : C.p, ch = q[2];
    if (oui && q[4]) { x.blocs = [...new Set([...lire(x).blocs, q[4]])]; }
    if (oui) { q[1].split(' ').filter(Boolean).forEach(r => { if (!rs.includes(r)) rs.push(r); }); if (ch) p[ch] = ch === 'depl' && avantP.depl && !/^non/i.test(avantP.depl) ? avantP.depl + ', ' + q[3].replace(/^oui, /, '') : q[3]; }
    else if (ch && !avantP[ch]) p[ch] = 'non';
    if (!cible()) { x.p = cp(C.p); x.risques = [...C.risques]; }
    save();
  }
  async function voirDossier(id) { R.dos = id; go({ page: 'dossier' }); try { await visites(id); } catch (e) { V.set(id, []); toast(e.message, true); } if (R.page === 'dossier' && R.dos === id && !dlg.open) render(); }
  const A = {
    dossier: d => { voirDossier(d.id); return false; }, visite: d => { commencer(d.id); R.page = 'consult'; }, modSal: d => { salForm(d.id); return false; }, nouveauSal: () => { salForm(''); return false; },
    det: () => { C.det = !C.det; }, edit: () => { C.edit = !C.edit; }, emb: () => { C.emb = !C.emb; }, contrat: d => { C.sal.contrat = C.sal.contrat === d.k ? '' : d.k; }, toutCons: () => { C.tout = !C.tout; },
    blocsTous: () => { C.blocsTous = !C.blocsTous; }, bloc: d => { const on = actifs().some(k => k.id === d.id); delete C.man[d.id]; if (actifs().some(k => k.id === d.id) === on) C.man[d.id] = !on; },
    rep: d => { delete C.neg[d.k]; if (C.pos[d.k]) delete C.pos[d.k]; else { C.pos[d.k] = { d: '' }; delete C.complet[d.k.split('|')[0]]; } }, repNon: d => { delete C.pos[d.k]; C.neg[d.k] = !C.neg[d.k]; }, papier: () => { imprimerPapier(); return false; }, complet: d => { C.complet[d.id] = !entier(bloc(d.id)); }, toutNon: d => { const z = bloc(d.id); aDire(z).forEach(x => { C.neg[cleQ(z, x)] = true; }); }, plier: d => { C.ouvert[d.id] = C.ouvert[d.id] === false; }, blocMod: d => { blocForm(d.id); return false; }, blocRet: d => { delete S.settings.blocs[d.id]; save(); },
    presc: d => { C.presc = C.presc.includes(d.id) ? C.presc.filter(k => k !== d.id) : [...C.presc, d.id]; }, resultat: d => { resultatForm(R.page === 'dossier' ? R.dos : C.dos, d.id); return false; },
    note: d => { C.q[d.k] = C.q[d.k] === +d.n ? '' : +d.n; }, onglet: d => { C.tab = d.k; }, copier: async () => { const p = copier(); render(); await p; }, retouche: () => { C.libre = texte(); }, auto: () => { C.libre = null; },
    copSynth: () => { presse(synthese()[0], 'Synthèse copiée.'); return false; }, copConcl: () => { presse(synthese()[1], 'Conclusion copiée.'); return false; }, amen: () => { amenForm(); return false; },
    ajRisque: d => { if (!C.risques.includes(d.k)) C.risques.push(d.k); }, retRisque: d => { const l = risquesDe(), i = l.indexOf(d.k); if (i >= 0) l.splice(i, 1); if (cible()) save(); },
    majFiche: () => { figer(poste(C.pid)); save(); toast('Fiche à jour pour tous les salariés de ce poste.'); }, oui: d => repondre(d.k, true), non: d => repondre(d.k, false),
    ficheVide: d => { const x = poste(d.id); x.p = {}; x.risques = []; save(); if (C?.pid === d.id) chargerPoste(); },
    poste: d => { go({ page: 'poste', poste: d.id }); return false; }, modPoste: d => { posteForm(d.id); return false; }, confirmer: d => { const x = poste(d.id), l = lire(x); x.p = l.p; x.risques = l.risques; delete x.rep; x.conf = today(); save(); toast('Fiche confirmée.'); },
    copActions: d => { presse(actionsDe(lire(poste(d.id)).risques).map(t => '- ' + maj1(t)).join('\n'), 'Actions copiées.'); return false; },
    filtre: d => { F[d.cle].f = d.k; }, liste: () => { choisirListe(); return false; }, cle: () => { montrerCle(); return false; }, copCle: d => { presse(d.k, 'Clé copiée.'); return false; }, imprCle: () => { document.body.classList.add('impr-cle'); print(); document.body.classList.remove('impr-cle'); return false; },
    cleOk: async () => { try { await api('PUT', '/api/cle', JSON.stringify({ secours: $('#cle-in').value }), { 'Content-Type': 'application/json' }); await charger(); toast('Dossiers rouverts.'); } catch (e) { toast(e.message, true); return false; } },
    penseTout: () => { R.penseTout = !R.penseTout; }, pense: d => ajouterPense(d.id), penseX: d => { ent(d.id).pense.splice(+d.i, 1); save(); }
  };
  function ajouterPense(id) { const i = $('#pb-in'), t = i.value.trim(); if (!t) return false; const e = ent(id); (e.pense = e.pense || []).push({ d: today(), t }); i.value = ''; save(); }
  document.addEventListener('click', async ev => {
    const x = ev.target.closest('[data-c]'); if (!x || !S) return;
    const r = await A[x.dataset.c]?.(x.dataset); if (r !== false && !dlg.open) render();
  });
  const rafraichir = () => { const t = $('#c-trame')?.scrollTop || 0; if ($('#c-droite')) $('#c-droite').innerHTML = droite(); if ($('#c-trame')) $('#c-trame').scrollTop = t; if ($('#c-ecart')) $('#c-ecart').innerHTML = ecartHtml(); };
  document.addEventListener('input', ev => {
    const t = ev.target, d = t.dataset; if (!S) return;
    if (d.filtre) { F[d.filtre].q = t.value; render(); return; }
    if (d.fp && cible()) { const x = cible(); x.p = { ...(x.p || {}), [d.fp]: t.value }; save(); return; }
    if (!C || !t.closest('.cons')) return;
    if (d.rep) { if (C.pos[d.rep]) C.pos[d.rep].d = t.value.trim(); } else if (d.m) { C.m[d.m] = t.value.trim(); mesMaj(); } else if (d.p) C.p[d.p] = t.value; else if (d.s) C.sal[d.s] = t.value; else if (d.q) { C.q[d.q] = t.value; C.rep = C.rep.filter(k => k !== d.q); } else if (t.id === 'c-libre') { C.libre = t.value; return; } else return;
    rafraichir();
  });
  document.addEventListener('change', async ev => {
    const t = ev.target; if (!S) return;
    if (t.dataset.conseil && C) { C.cons = t.checked ? [...C.cons, t.dataset.conseil] : C.cons.filter(x => x !== t.dataset.conseil); rafraichir(); return; }
    if (t.id === 'c-risque' && t.value) { const l = risquesDe(); l.push(t.value); if (cible()) save(); }
    else if (t.id === 'c-modele' && t.value) { const x = poste(t.dataset.id); x.mod = t.value; save(); if (C?.pid === x.id) chargerPoste(); }
    else if (t.id === 'c-ent') { const f = D.get(C.dos); f.entId = t.value; f.posteId = ''; f.ec = {}; chargerPoste(); await envoyer(C.dos); }
    else if (t.id === 'c-poste' && t.value) {
      const f = D.get(C.dos); let x = poste(t.value);
      if (t.value === '+') { const n = prompt('Nom du poste'); if (!n?.trim()) { render(); return; } x = posteDe(f.entId, n) || creerPoste(f.entId, n); save(); }
      f.posteId = x.id; f.ec = {}; chargerPoste(); await envoyer(C.dos);
    } else return;
    render();
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.id === 'pb-in') { ev.preventDefault(); if (ajouterPense(ev.target.dataset.id) !== false) render(); } });

  window.addEventListener('beforeunload', e => { if (C && !C.cop && (C.q.bien !== '' || C.q.concl || C.libre !== null || Object.keys(C.pos).length || Object.keys(C.neg).length)) { e.preventDefault(); e.returnValue = ''; } });   // visite commencée, trame pas encore copiée

  document.head.insertAdjacentHTML('beforeend', `<style>
    .b.vio{background:var(--accent-bg);color:var(--accent)} .chip.sel{background:var(--accent-bg);border-color:var(--accent);color:var(--accent)}
    .fi{font:inherit;border:1px solid var(--line);border-radius:8px;padding:8px 10px;width:100%;background:#fff;color:var(--ink)} .grow{flex:1}
    .wrap:has(.cons){max-width:1320px} .cons{display:grid;grid-template-columns:minmax(0,1fr) minmax(360px,44%);gap:16px;align-items:start} .cons .droite{position:sticky;top:12px} .cons .card{margin-bottom:14px} .cons .card h2{flex-wrap:wrap}
    @media(max-width:1050px){.cons{grid-template-columns:minmax(0,1fr)}.cons .droite{position:static}}
    .qui{font-size:18px!important} .qui small{display:block;font-size:12.5px;font-weight:400;color:var(--muted)} .ligne{display:flex;flex-wrap:wrap;gap:8px;align-items:center} .ligne b{flex:1 1 220px} .detail{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)} .chips .grow{flex:1} .large{grid-column:1/-1} .cons .f textarea,.card .f textarea{min-height:54px}
    .bande{margin-top:10px;padding:9px 12px;border-radius:9px;font-size:13px;display:grid;gap:4px;justify-items:start} .bande.grise{background:#f6f7f9} .bande.orange{background:var(--amber-bg)} .bande.verte{background:var(--green-bg)} .bande.violette{background:var(--accent-bg)} .bande + .row2,.bande + .kv{margin-top:12px}
    .oui{display:flex;gap:6px;align-items:center;width:100%;padding:4px 0;border-bottom:1px solid var(--line)} .oui span{flex:1}
    .fam{margin-top:12px} .fam>span{display:block;font-size:12.3px;font-weight:700;color:var(--muted);margin-bottom:5px}
    .ech{display:flex;gap:4px;align-items:center;margin-bottom:8px} .ech span{width:92px;flex:none;font-size:12.5px;font-weight:600;color:var(--muted)} .ech button{flex:1 1 20px;max-width:36px;height:30px;padding:0;border:1px solid var(--line);background:#fff;border-radius:7px;font-weight:600;color:var(--grey);cursor:pointer} .ech button.on{background:var(--accent);border-color:var(--accent);color:#fff}
    .gq{border-bottom:1px solid #f0f1f4;padding:6px 0} .gq-l{display:flex;gap:8px;align-items:flex-start} .gq-l>span{flex:1} .gq small{display:block;color:var(--muted);font-size:12.3px;line-height:1.4} .gq .chip{flex:none} .gq.pos{background:var(--red-bg);margin:0 -10px;padding:7px 10px;border-radius:8px} .gq.pos .chip.sel{background:#fff;border-color:var(--red);color:var(--red)} .gq .fi{margin-top:6px} .alors{margin-top:6px;font-weight:600} .gq-t{font-size:12.3px;font-weight:700;color:var(--muted);margin:12px 0 2px} .idee{margin:0 0 8px;color:var(--grey);font-size:13.3px}
    .bas-bloc{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap} .bloc-t{border:0;background:none;font:inherit;font-weight:700;text-align:left;cursor:pointer;padding:0;color:var(--ink)} .reperes{margin-top:8px} .reperes summary{cursor:pointer;color:var(--accent);font-weight:600;font-size:12.8px} .reperes .kv{margin-top:8px;font-size:13px} .rp{padding:0 0 7px;line-height:1.45} .rp i{font-style:normal;color:var(--accent);font-weight:600} .reperes a{color:var(--accent)} .bloc-p summary{cursor:pointer;display:flex;gap:10px;align-items:center;flex-wrap:wrap} .mes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 12px} .edl{display:grid;grid-template-columns:repeat(4,minmax(0,1fr)) 24px;gap:6px;margin-bottom:6px} .edl label{grid-column:1/-1;margin:-2px 0 4px} .edl textarea{font:inherit;font-size:13px;border:1px solid var(--line);border-radius:7px;padding:5px 7px;resize:vertical;min-width:0}
    .repris{color:var(--accent);font-weight:400;font-size:12px} .conseils label{display:block;padding:4px 0;cursor:pointer} .conseils input{accent-color:var(--accent)} .point{padding:4px 0;border-bottom:1px solid #f0f1f4;font-size:13.5px}
    .pb{display:grid;grid-template-columns:78px 1fr auto;gap:8px;padding:5px 0;border-bottom:1px solid #f0f1f4} .ajout{display:flex;gap:8px;margin-top:10px}
    .txt{font-size:13.3px;line-height:1.5;background:#fbfbfd;border:1px solid var(--line);border-radius:9px;padding:11px 12px;max-height:54vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere} .txt i{font-style:normal;background:#ffe9b8;border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone} .txt i.ok{background:var(--green-bg)} textarea.txt{width:100%;height:54vh;font:inherit;font-size:13.3px}
    .go1{display:block;width:100%;margin-top:12px;padding:10px 14px;white-space:normal} .go1 small{display:block;font-weight:400;font-size:12.5px} .go1.fait{background:var(--green-bg);border-color:#8cc9a6;color:var(--green)}
    .alertes{list-style:none;margin:10px 0 0;padding:0;font-size:13px} .alertes li{display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line)} .alertes span{flex:1}
    .risques{list-style:none;margin:0 0 10px;padding:0} .risques li{display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid #f0f1f4;font-weight:600;font-size:13px} .risques span{flex:1;overflow-wrap:anywhere} .risques small{color:var(--muted);font-weight:400}
    .tab-c{padding:6px 14px;overflow-x:auto} .tab-c td,.tab-c th{padding:7px 8px;text-align:left;border-bottom:1px solid #f0f1f4;vertical-align:top} .tab-c .link{text-align:left} .tab-c .b,.tab-c td.small.muted,.tab-c .differe{white-space:nowrap} .differe{color:var(--amber);font-weight:600}
    .modele summary{display:grid;grid-template-columns:230px 54px 1fr;gap:10px;align-items:center;padding:8px 4px;cursor:pointer;border-bottom:1px solid #f0f1f4;list-style:none} .modele summary .b{justify-self:start} .modele[open] summary{background:var(--accent-bg)}
    .visite summary{cursor:pointer;font-weight:600;padding:8px 0;border-bottom:1px solid var(--line)} .visite pre{font:inherit;font-size:13.3px;white-space:pre-wrap;overflow-wrap:anywhere;background:#fbfbfd;margin:0;padding:11px 12px}
    .cle{font:600 16px/1.7 Consolas,monospace;background:#f6f7f9;border:1px solid var(--line);border-radius:9px;padding:12px 14px;overflow-wrap:anywhere;user-select:all}
    #papier{display:none} @media print{@page{margin:11mm} .impr-papier #root,.impr-papier dialog,.impr-papier .toast{display:none!important} .impr-papier{background:#fff;height:auto} .impr-papier #papier{display:block;font-size:12.3px;line-height:1.3;color:#000} #papier h1{font-size:20px;margin:0 0 3px} #papier h2{font-size:13.5px;margin:7px 0 2px;border-bottom:1px solid #000} #papier p{margin:3px 0} #papier .p-autre{margin-top:10px;display:flex;gap:8px} #papier .p-autre i{flex:1} #papier i.court{width:80px} #papier i{display:inline-block;width:170px;border-bottom:1px solid #000;margin-right:18px} #papier .p-q{padding:2.4px 0;border-bottom:1px dotted #999;break-inside:avoid} #papier .p-q>span{display:block} #papier .p-r label{display:inline-block;white-space:nowrap;margin:1px 16px 0 0} #papier b{display:inline-block;width:11px;height:11px;border:1.3px solid #000;margin:0 5px 0 0;vertical-align:-1px} #papier .p-bas{margin-top:8px;border-top:1px solid #000;padding-top:5px}}
    @media print{.impr-cle #root,.impr-cle .actions,.impr-cle .toast{display:none!important}}
  </style>`);

  const pages = { consult: pageConsult, salaries: pageSalaries, dossier: pageDossier, postes: pagePostes, poste: pagePoste };
  const barre = () => !actif() ? '' : [['consult', '🩺', 'Consultation'], ['salaries', '👤', 'Salariés'], ['postes', '🗂️', 'Fiches de poste']].map(([p, i, t]) => `<button class="side-item ${R.page === p || (p === 'salaries' && R.page === 'dossier') || (p === 'postes' && R.page === 'poste') ? 'on' : ''}" data-act="go" data-page="${p}">${i} <span class="nm">${t}</span></button>`).join('');
  function recherche(q) {
    if (!actif() || !D.size) return ''; const m = norm(q).split(/\s+/).filter(Boolean), l = [...D].filter(([, f]) => (t => m.every(x => t.includes(x)))(texteSal(f))).slice(0, 30);
    return l.length ? `<div class="sec">Salariés <span class="muted small">${l.length === 30 ? '30 premiers' : l.length}</span></div>${tableSalaries(l)}` : '';
  }
  return { charger, actes, ouvrirActe, finDeVisite, pages, barre, ongletEnt, nbSalaries, reglages, recherche, actif };
})();
