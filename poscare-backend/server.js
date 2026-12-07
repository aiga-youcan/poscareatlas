const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const xlsx = require('xlsx');

const app = express();
app.use(cors());
app.use(express.json({ limit: '15mb' }));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const DB_FILE = path.join(__dirname, 'db.json');
const sessions = new Map();

const DEFAULT_USERS = [
  { id: 101, name: 'Agent Réception', email: 'reception@poscare.ma', password: '123456', role: 'Reception', partner_id: null },
  { id: 102, name: 'Technicien Atelier', email: 'tech@poscare.ma', password: '123456', role: 'Technician', partner_id: null },
  { id: 103, name: 'Responsable SAV', email: 'manager@poscare.ma', password: '123456', role: 'Manager', partner_id: null },
  { id: 104, name: 'Atlas Payments', email: 'partner@poscare.ma', password: '123456', role: 'Partner', partner_id: 1 }
];

// Initialiser la base de données locale complète (db.json)
function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initialData = {
      users: [...DEFAULT_USERS],
      partners: [
        { id: 1, name: 'Atlas Payments' },
        { id: 2, name: 'CMI / Banques' }
      ],
      problem_list: [
        { id: 1, label: 'Écran cassé / Tactile HS' },
        { id: 2, label: 'Lecteur carte puce défectueux' },
        { id: 3, label: 'Problème batterie / Charge' },
        { id: 4, label: 'Imprimante thermique bloquée' },
        { id: 5, label: 'Erreur système / Tamper' }
      ],
      part_list: [
        { id: 1, name: 'Écran LCD Feitian F20', price: 450 },
        { id: 2, name: 'Batterie Li-ion 2600mAh', price: 180 },
        { id: 3, name: 'Lecteur SmartCard', price: 220 },
        { id: 4, name: 'Module Imprimante', price: 300 },
        { id: 5, name: 'Carte Mère F20', price: 850 },
        { id: 6, name: 'Clavier Numérique', price: 150 },
        { id: 7, name: 'Connecteur USB-C', price: 120 }
      ],
      terminals: [],
      repair_requests: [],
      repairs: [],
      status_history: [],
      parts_used: [],
      notifications: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
    return initialData;
  }

  const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  ['users', 'partners', 'problem_list', 'part_list', 'terminals', 'repair_requests', 'repairs', 'status_history', 'parts_used', 'notifications'].forEach(key => {
    if (!Array.isArray(data[key])) data[key] = [];
  });

  // Garantir que les comptes par défaut existent toujours
  let addedDefault = false;
  DEFAULT_USERS.forEach(defUser => {
    if (!data.users.some(u => u.email.toLowerCase() === defUser.email.toLowerCase())) {
      data.users.push({ ...defUser });
      addedDefault = true;
    }
  });
  if (addedDefault) writeDB(data);

  return data;
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

const VALID_ROLES = ['Partner', 'Reception', 'Technician', 'Manager'];
const VALID_STATUSES = [
  'Submitted', 'Received', 'Diagnosing', 'Awaiting approval', 'Repairing',
  'QC check', 'No fault / scrap', 'Ready to ship', 'Shipped', 'Closed'
];

function normalizeStatus(status) {
  const raw = String(status || '').trim();
  const key = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  const map = {
    'submitted': 'Submitted',
    'soumise': 'Submitted',
    'soumis': 'Submitted',
    'received': 'Received',
    'recue': 'Received',
    'recu': 'Received',
    'diagnosing': 'Diagnosing',
    'diagnostic': 'Diagnosing',
    'en diagnostic': 'Diagnosing',
    'awaiting approval': 'Awaiting approval',
    'en attente d\'approbation': 'Awaiting approval',
    'en attente d approbation': 'Awaiting approval',
    'attente approbation': 'Awaiting approval',
    'repairing': 'Repairing',
    'reparation': 'Repairing',
    'en reparation': 'Repairing',
    'qc check': 'QC check',
    'controle qualite': 'QC check',
    'no fault / scrap': 'No fault / scrap',
    'aucun defaut / rebut': 'No fault / scrap',
    'ready to ship': 'Ready to ship',
    'pret a expedier': 'Ready to ship',
    'shipped': 'Shipped',
    'expedie': 'Shipped',
    'expediee': 'Shipped',
    'closed': 'Closed',
    'cloture': 'Closed',
    'cloturee': 'Closed'
  };
  return map[key] || raw;
}

function formatHistoryEntry(entry) {
  const st = normalizeStatus(entry.new_status || entry.status);
  const actor = entry.changed_by || entry.actor_name || entry.user_name || 'Système';
  const dateStr = entry.created_at || entry.timestamp || new Date().toISOString();
  return {
    ...entry,
    status: st,
    new_status: st,
    changed_by: actor,
    actor_name: actor,
    user_name: actor,
    created_at: dateStr,
    timestamp: dateStr
  };
}

function normalizedRole(role) {
  return String(role || '').trim().toLowerCase();
}

function isPartnerRequest(req) {
  return req.user && normalizedRole(req.user.role) === 'partner';
}

function partnerOwns(req, partnerId) {
  return !isPartnerRequest(req) || String(req.user.partner_id) === String(partnerId);
}

// Middleware d'autorisation par rôle côté Backend
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentification requise.' });
    const userRole = normalizedRole(req.user.role);
    const allowed = allowedRoles.map(r => normalizedRole(r));
    if (!allowed.includes(userRole)) {
      return res.status(403).json({ error: 'Accès refusé pour votre rôle.' });
    }
    next();
  };
}

function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, user.id);
  return token;
}

function getPublicUser(user, db) {
  const partner = db.partners.find(p => p.id === user.partner_id);
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    partner_id: user.partner_id,
    partner_name: partner ? partner.name : null,
    access_token: createSession(user)
  };
}

function isUnderWarranty(terminal) {
  return Boolean(terminal && terminal.warranty_end_date &&
    new Date(terminal.warranty_end_date) >= new Date(new Date().toISOString().slice(0, 10)));
}

function warrantyDaysRemaining(terminal) {
  if (!terminal || !terminal.warranty_end_date) return null;
  const expiry = new Date(`${terminal.warranty_end_date}T00:00:00Z`);
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.ceil((expiry - today) / 86400000);
}

function addNotification(db, role, repair, partnerId, title, message) {
  const partner = role === 'Partner'
    ? db.partners.find(entry => String(entry.id) === String(partnerId))
    : null;
  db.notifications.push({
    id: `NOT-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    role,
    target_role: role,
    partner_id: role === 'Partner' ? partnerId : null,
    target_partner_id: role === 'Partner' ? partnerId : null,
    target_partner_name: partner ? partner.name : null,
    repair_id: repair.id,
    serial_number: repair.serial_number,
    title,
    message,
    read: false,
    is_read: false,
    created_at: new Date().toISOString()
  });
}

function notificationRole(notification) {
  return normalizedRole(notification.target_role || notification.role);
}

function notificationIsUnread(notification) {
  return !(notification.is_read === true || notification.read === true);
}

function notificationTargetsPartner(notification, partner) {
  const targetId = notification.target_partner_id ?? notification.partner_id;
  const targetName = notification.target_partner_name ?? notification.partner_name;
  if ((targetId === null || targetId === undefined || String(targetId).trim() === '') &&
      (typeof targetName !== 'string' || targetName.trim() === '')) {
    return true;
  }
  if (targetId !== null && targetId !== undefined && String(targetId).trim() !== '') {
    return String(targetId) === String(partner.id);
  }
  return normalizedRole(targetName) === normalizedRole(partner.name);
}

function notifyRepairStatus(db, repair, terminal, oldStatus, newStatus, actorName) {
  const partner = db.partners.find(entry => String(entry.id) === String(terminal.partner_id));
  const partnerName = partner ? partner.name : 'Partenaire';
  const serial = repair.serial_number;
  if (newStatus === 'Received') {
    addNotification(db, 'Technician', repair, null, 'Terminal reçu à l’atelier', `TPE ${serial} reçu à l’atelier, prêt pour diagnostic.`);
  }
  if (newStatus === 'Awaiting approval') {
    const total = Number(repair.quote && repair.quote.total || 0).toFixed(2);
    addNotification(db, 'Partner', repair, terminal.partner_id, 'Validation du devis requise', `Devis en attente de votre validation pour le terminal ${serial} — Total : ${total} DH.`);
    addNotification(db, 'Manager', repair, null, 'Devis transmis au partenaire', `Le devis hors garantie pour ${serial} a été transmis au partenaire propriétaire pour validation — Total : ${total} DH.`);
  }
  if (newStatus === 'Repairing' && oldStatus === 'Awaiting approval') {
    addNotification(db, 'Technician', repair, null, 'Devis approuvé', `Devis approuvé pour ${serial}, réparation autorisée.`);
  }
  if (newStatus === 'Ready to ship' && oldStatus === 'QC check') {
    addNotification(db, 'Reception', repair, null, 'Terminal prêt à expédier', `TPE ${serial} prêt pour expédition.`);
    addNotification(db, 'Manager', repair, null, 'Terminal prêt à expédier', `TPE ${serial} prêt pour expédition.`);
  }
  if (newStatus === 'Shipped') {
    addNotification(db, 'Partner', repair, terminal.partner_id, 'Terminal expédié', `Votre TPE ${serial} a été expédié — confirmez la réception.`);
  }
  if (newStatus === 'Closed' && oldStatus === 'Shipped') {
    addNotification(db, 'Manager', repair, null, 'Ticket clôturé', `Ticket ${serial} clôturé par ${actorName || partnerName}.`);
  }
}

function userCanTransition(role, currentStatus, nextStatus) {
  const from = normalizeStatus(currentStatus);
  const to = normalizeStatus(nextStatus);
  const transitions = {
    Submitted: { Received: ['Reception', 'Manager'] },
    Received: { Diagnosing: ['Technician', 'Manager'] },
    Diagnosing: {
      Repairing: ['Technician', 'Manager'],
      'No fault / scrap': ['Technician', 'Manager'],
      'Awaiting approval': ['Technician', 'Manager']
    },
    'Awaiting approval': {
      Repairing: ['Partner', 'Manager'],
      'Ready to ship': ['Partner', 'Manager']
    },
    Repairing: { 'QC check': ['Technician', 'Manager'] },
    'QC check': {
      'Ready to ship': ['Technician', 'Manager'],
      Repairing: ['Technician', 'Manager']
    },
    'No fault / scrap': { 'Ready to ship': ['Technician', 'Manager'] },
    'Ready to ship': { Shipped: ['Reception', 'Manager'] },
    Shipped: { Closed: ['Partner', 'Manager'] }
  };
  return Boolean(transitions[from] && transitions[from][to] &&
    transitions[from][to].some(allowedRole => normalizedRole(allowedRole) === normalizedRole(role)));
}

// Healthcheck
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', mode: 'Local JSON Pro' });
});

// 0. REGISTER (Nouveau compte)
app.post('/api/register', (req, res) => {
  const { name, full_name, email, password, role, partner_name } = req.body;
  const userName = typeof name === 'string' ? name.trim() : (typeof full_name === 'string' ? full_name.trim() : '');
  const userEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const userPassword = typeof password === 'string' ? password : '';
  const userRole = role;
  if (!userName || !userEmail || !userPassword) {
    return res.status(400).json({ error: "Tous les champs sont obligatoires !" });
  }
  if (!VALID_ROLES.includes(userRole)) {
    return res.status(400).json({ error: "Choisissez un rôle valide !" });
  }
  if (userRole === 'Partner' && (typeof partner_name !== 'string' || !partner_name.trim())) {
    return res.status(400).json({ error: "Le nom du partenaire est obligatoire !" });
  }

  const db = readDB();
  if (db.users.find(u => u.email.toLowerCase() === userEmail)) {
    return res.status(409).json({ error: "Cet email existe déjà !" });
  }

  let partnerId = null;
  if (userRole === 'Partner') {
    const pName = partner_name.trim();
    let existingPartner = db.partners.find(p => p.name.toLowerCase() === pName.toLowerCase());
    if (!existingPartner) {
      existingPartner = { id: db.partners.length + 1, name: pName };
      db.partners.push(existingPartner);
    }
    partnerId = existingPartner.id;
  }

  const newUser = {
    id: Date.now(),
    name: userName,
    email: userEmail,
    password: userPassword,
    role: userRole,
    partner_id: partnerId
  };
  db.users.push(newUser);
  writeDB(db);

  res.status(201).json(getPublicUser(newUser, db));
});

// 1. LOGIN RÉEL (Avec Rôle)
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const db = readDB();
  const user = db.users.find(u => u.email.toLowerCase() === (email || '').toLowerCase() && u.password === password);
  if (!user) {
    return res.status(401).json({ error: "Email ou Mot de passe incorrect !" });
  }
  res.json(getPublicUser(user, db));
});

// Protection globale des routes /api
app.use('/api', (req, res, next) => {
  const authorization = req.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const userId = sessions.get(token);
  if (!userId) return res.status(401).json({ error: 'Authentification requise.' });
  const db = readDB();
  const user = db.users.find(entry => String(entry.id) === String(userId));
  if (!user) {
    sessions.delete(token);
    return res.status(401).json({ error: 'Session invalide.' });
  }
  req.user = user;
  req.sessionToken = token;
  next();
});

app.post('/api/logout', (req, res) => {
  sessions.delete(req.sessionToken);
  res.json({ success: true });
});

app.get('/api/notifications', (req, res) => {
  const role = normalizedRole(req.query.role || req.user.role);
  if (!['partner', 'reception', 'technician', 'manager'].includes(role)) {
    return res.status(400).json({ error: 'Rôle invalide.' });
  }
  if (role !== normalizedRole(req.user.role)) {
    return res.status(403).json({ error: 'Notifications non autorisées pour ce rôle.' });
  }
  const db = readDB();
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner') {
    const requestedPartnerId = String(req.query.partner_id || '').trim();
    const requestedPartnerName = String(req.query.partner_name || '').trim();
    if (!partner ||
        (requestedPartnerId && requestedPartnerId !== String(partner.id)) ||
        (requestedPartnerName && normalizedRole(requestedPartnerName) !== normalizedRole(partner.name))) {
      return res.status(403).json({ error: 'Notifications non autorisées pour ce partenaire.' });
    }
  }
  const notifications = db.notifications.filter(notification =>
    notificationRole(notification) === role &&
    (role !== 'partner' || notificationTargetsPartner(notification, partner))
  )
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(notifications.map(notification => ({
    ...notification,
    target_role: notificationRole(notification),
    target_partner_id: notification.target_partner_id ?? notification.partner_id ?? null,
    read: !notificationIsUnread(notification),
    is_read: !notificationIsUnread(notification)
  })));
});

app.put('/api/notifications/read-all', (req, res) => {
  const db = readDB();
  const readAt = new Date().toISOString();
  const role = normalizedRole(req.user.role);
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner' && !partner) {
    return res.status(403).json({ error: 'Aucun partenaire associé à ce compte.' });
  }
  const notifications = db.notifications.filter(notification =>
    notificationRole(notification) === role &&
    (role !== 'partner' || notificationTargetsPartner(notification, partner))
  );
  notifications.forEach(notification => {
    notification.is_read = true;
    notification.read = true;
    notification.read_at = readAt;
  });
  writeDB(db);
  res.json({ success: true, updated: notifications.length });
});

app.put('/api/notifications/:id/read', (req, res) => {
  const db = readDB();
  const notification = db.notifications.find(entry => entry.id === req.params.id);
  const role = normalizedRole(req.user.role);
  const partner = role === 'partner'
    ? db.partners.find(entry => String(entry.id) === String(req.user.partner_id))
    : null;
  if (role === 'partner' && !partner) {
    return res.status(404).json({ error: 'Notification introuvable.' });
  }
  if (!notification || notificationRole(notification) !== role ||
      (role === 'partner' && !notificationTargetsPartner(notification, partner))) {
    return res.status(404).json({ error: 'Notification introuvable.' });
  }
  notification.is_read = true;
  notification.read = true;
  notification.read_at = new Date().toISOString();
  writeDB(db);
  res.json({ success: true, notification });
});

// 2. LISTES STANDARD (Problèmes, Pièces)
app.get('/api/metadata', (req, res) => {
  const db = readDB();
  res.json({ problems: db.problem_list, parts: db.part_list });
});

// 2.5 LISTE DE TOUS LES TERMINAUX
app.get('/api/terminals', (req, res) => {
  const db = readDB();
  const list = db.terminals.filter(t => partnerOwns(req, t.partner_id));
  const enriched = list
    .sort((a, b) => a.serial_number.localeCompare(b.serial_number))
    .map(t => {
      const partner = db.partners.find(p => p.id === t.partner_id);
      const repairCount = db.repairs.filter(r => r.serial_number === t.serial_number).length;
      return {
        ...t,
        partner_name: partner ? partner.name : 'N/A',
        repair_count: repairCount,
        is_under_warranty: isUnderWarranty(t),
        warranty_days_remaining: warrantyDaysRemaining(t)
      };
    });
  res.json(enriched);
});

// 3. FICHE TERMINAL COMPLÈTE
app.get('/api/terminals/:serial', (req, res) => {
  const { serial } = req.params;
  const db = readDB();
  const terminal = db.terminals.find(t => t.serial_number === serial);
  if (!terminal || !partnerOwns(req, terminal.partner_id)) {
    return res.status(404).json({ error: "Terminal introuvable dans la base !" });
  }
  const partner = db.partners.find(p => p.id === terminal.partner_id);
  const history = db.repairs
    .filter(r => r.serial_number === serial)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(r => {
      const prob = db.problem_list.find(pl => pl.id === r.reported_problem_id);
      return { ...r, status: normalizeStatus(r.status), problem_label: prob ? prob.label : 'Autre' };
    });

  res.json({
    ...terminal,
    partner_name: partner ? partner.name : 'N/A',
    is_under_warranty: isUnderWarranty(terminal),
    warranty_days_remaining: warrantyDaysRemaining(terminal),
    repair_count: history.length,
    repair_history: history
  });
});

// 4. RÉCUPÉRER TOUTES LES RÉPARATIONS
app.get('/api/repairs', (req, res) => {
  const db = readDB();
  let enriched = db.repairs.filter(r => {
    const terminal = db.terminals.find(term => term.serial_number === r.serial_number);
    return terminal && partnerOwns(req, terminal.partner_id);
  }).map(r => {
    const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
    const p = db.partners.find(part => part.id === t.partner_id);
    const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
    return {
      ...r,
      status: normalizeStatus(r.status),
      model: t.model || 'Feitian F20',
      batch_number: t.batch_number || 'N/A',
      purchase_date: t.purchase_date,
      warranty_end_date: t.warranty_end_date,
      partner_id: t.partner_id,
      partner_name: p ? p.name : 'N/A',
      problem_label: pl ? pl.label : 'Diagnostic requis',
      repair_count: db.repairs.filter(entry => entry.serial_number === r.serial_number).length,
      previous_repair_count: Math.max(0, db.repairs.filter(entry => entry.serial_number === r.serial_number).length - 1),
      is_under_warranty: isUnderWarranty(t),
      warranty_days_remaining: warrantyDaysRemaining(t),
      status_history: db.status_history.filter(event => event.repair_id === r.id).map(formatHistoryEntry)
    };
  });
  enriched.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(enriched);
});

// 5. DÉTAILS D'UNE RÉPARATION
app.get('/api/repairs/:id', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const r = db.repairs.find(rep => String(rep.id) === String(id));
  if (!r) return res.status(404).json({ error: "Not found" });

  const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
  if (!partnerOwns(req, t.partner_id)) return res.status(404).json({ error: "Not found" });
  const p = db.partners.find(part => part.id === t.partner_id);
  const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
  const statusHistory = db.status_history.filter(h => h.repair_id === id).map(formatHistoryEntry);
  const partsUsed = db.parts_used
    .filter(pu => pu.repair_id === id)
    .map(pu => {
      const pt = db.part_list.find(part => part.id === pu.part_id) || {};
      return { id: pu.id, quantity: pu.quantity, name: pt.name, price: pt.price };
    });

  res.json({
    ...r,
    status: normalizeStatus(r.status),
    model: t.model || 'Feitian F20',
    batch_number: t.batch_number,
    purchase_date: t.purchase_date,
    warranty_end_date: t.warranty_end_date,
    partner_id: t.partner_id,
    partner_name: p ? p.name : 'N/A',
    problem_label: pl ? pl.label : 'Diagnostic requis',
    is_under_warranty: isUnderWarranty(t),
    repair_count: db.repairs.filter(entry => entry.serial_number === r.serial_number).length,
    previous_repair_count: Math.max(0, db.repairs.filter(entry => entry.serial_number === r.serial_number).length - 1),
    warranty_days_remaining: warrantyDaysRemaining(t),
    status_history: statusHistory,
    parts_used: partsUsed
  });
});

// 6. CRÉER DEMANDE MULTI-TPE (Partenaire uniquement)
app.post('/api/requests', requireRole('Partner'), (req, res) => {
  const { items } = req.body;
  if (!Array.isArray(items) || items.length === 0 || items.some(item =>
    !item || typeof item.serial_number !== 'string' || !item.serial_number.trim())) {
    return res.status(400).json({ error: "Ajoutez au moins un terminal !" });
  }

  const db = readDB();
  const partner_id = req.user.partner_id;
  if (partner_id == null) return res.status(403).json({ error: 'Aucun partenaire associé à ce compte.' });

  for (const item of items) {
    const serial = item.serial_number.trim();
    const existingTerminal = db.terminals.find(entry => entry.serial_number.toLowerCase() === serial.toLowerCase());
    if (existingTerminal && String(existingTerminal.partner_id) !== String(partner_id)) {
      return res.status(403).json({ error: `Le terminal ${serial} appartient à un autre partenaire.` });
    }
    if (!existingTerminal && (
      typeof item.model !== 'string' || !item.model.trim() ||
      typeof item.purchase_date !== 'string' || Number.isNaN(Date.parse(item.purchase_date))
    )) {
      return res.status(400).json({ error: `Le modèle et la date d’achat sont requis pour le nouveau terminal ${serial}.` });
    }
  }

  const requestId = `REQ-${Date.now()}`;
  const requestCreatedAt = new Date().toISOString();
  db.repair_requests.push({ id: requestId, partner_id, created_at: requestCreatedAt });

  const createdRepairs = [];

  items.forEach((item, i) => {
    const serial = item.serial_number.trim();
    let term = db.terminals.find(t => t.serial_number.toLowerCase() === serial.toLowerCase());
    if (term && String(term.partner_id) !== String(partner_id)) return;

    if (!term) {
      const purchaseDate = typeof item.purchase_date === 'string' && !Number.isNaN(Date.parse(item.purchase_date))
        ? new Date(`${item.purchase_date.slice(0, 10)}T00:00:00Z`)
        : new Date();
      const warrantyEndDate = new Date(purchaseDate);
      warrantyEndDate.setUTCFullYear(warrantyEndDate.getUTCFullYear() + 1);
      term = {
        serial_number: serial,
        model: typeof item.model === 'string' ? item.model.trim() : 'Feitian F20',
        batch_number: item.batch_number || 'LOT-2026',
        purchase_date: purchaseDate.toISOString().slice(0, 10),
        warranty_end_date: warrantyEndDate.toISOString().slice(0, 10),
        partner_id
      };
      db.terminals.push(term);
    }

    const repairId = `REP-${Date.now()}-${i + 1}`;
    const newRepair = {
      id: repairId,
      request_id: requestId,
      serial_number: term.serial_number,
      reported_problem_id: Number(item.reported_problem_id) || 1,
      description: item.description || '',
      status: 'Submitted',
      created_at: requestCreatedAt,
      updated_at: requestCreatedAt
    };
    db.repairs.push(newRepair);

    db.status_history.push(formatHistoryEntry({
      id: `HIST-${Date.now()}-${i + 1}`,
      repair_id: repairId,
      status: 'Submitted',
      note: 'Demande soumise par le partenaire',
      changed_by: req.user.name,
      created_at: requestCreatedAt
    }));

    addNotification(
      db,
      'Reception',
      newRepair,
      null,
      'Nouvelle demande de réparation',
      `Nouveau ticket soumis pour le terminal ${term.serial_number}.`
    );

    createdRepairs.push(newRepair);
  });

  writeDB(db);
  res.status(201).json({ request_id: requestId, repairs: createdRepairs });
});

// 7. METTRE À JOUR LE STATUT (Contrôle d'accès strict par rôle côté Backend)
function handleStatusUpdate(req, res) {
  const { id } = req.params;
  const rawStatus = req.body.status || req.body.new_status || req.body.newStatus;
  const note = req.body.note || req.body.comment || '';
  const quote = req.body.quote;
  const nextStatus = normalizeStatus(rawStatus);

  if (!VALID_STATUSES.includes(nextStatus)) {
    return res.status(400).json({ error: `Statut invalide: ${rawStatus}` });
  }

  const db = readDB();
  const repair = db.repairs.find(r => String(r.id) === String(id));
  if (!repair) return res.status(404).json({ error: 'Réparation introuvable.' });

  const terminal = db.terminals.find(t => t.serial_number === repair.serial_number) || {};
  if (!partnerOwns(req, terminal.partner_id)) {
    return res.status(403).json({ error: 'Accès non autorisé.' });
  }

  const currentStatus = normalizeStatus(repair.status);
  if (!userCanTransition(req.user.role, currentStatus, nextStatus)) {
    return res.status(403).json({ error: `Transition non autorisée de "${currentStatus}" vers "${nextStatus}" pour le rôle ${req.user.role}.` });
  }

  repair.status = nextStatus;
  repair.updated_at = new Date().toISOString();
  if (quote && typeof quote === 'object') {
    repair.quote = quote;
  }

  db.status_history.push(formatHistoryEntry({
    id: `HIST-${Date.now()}`,
    repair_id: repair.id,
    old_status: currentStatus,
    status: nextStatus,
    note,
    changed_by: req.user.name,
    created_at: repair.updated_at
  }));

  notifyRepairStatus(db, repair, terminal, currentStatus, nextStatus, req.user.name);
  writeDB(db);

  res.json({ success: true, repair });
}

app.put('/api/repairs/:id/status', handleStatusUpdate);
app.patch('/api/repairs/:id/status', handleStatusUpdate);
app.post('/api/repairs/:id/status', handleStatusUpdate);
app.put('/api/repairs/:id', handleStatusUpdate);
app.patch('/api/repairs/:id', handleStatusUpdate);

// 8. AJOUTER DES PIÈCES DÉTACHÉES (Technicien ou Manager uniquement)
app.post('/api/repairs/:id/parts', requireRole('Technician', 'Manager'), (req, res) => {
  const { id } = req.params;
  const { part_id, quantity } = req.body;

  const db = readDB();
  const repair = db.repairs.find(r => String(r.id) === String(id));
  if (!repair) return res.status(404).json({ error: 'Réparation introuvable.' });

  const part = db.part_list.find(p => String(p.id) === String(part_id));
  if (!part) return res.status(404).json({ error: 'Pièce introuvable.' });

  const entry = {
    id: `PU-${Date.now()}`,
    repair_id: id,
    part_id: part.id,
    quantity: Math.max(1, Number(quantity) || 1),
    added_by: req.user.name,
    created_at: new Date().toISOString()
  };
  db.parts_used.push(entry);
  writeDB(db);

  res.status(201).json(entry);
});

// 9. IMPORT EXCEL DES TERMINAUX (Réception, Manager ou Partenaire)
app.post('/api/terminals/import', requireRole('Reception', 'Manager', 'Partner'), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier Excel fourni.' });
  const db = readDB();
  const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(sheet);

  let imported = 0;
  rows.forEach(row => {
    const serial = String(row.serial_number || row.Serial || row.SN || '').trim();
    if (!serial) return;
    const exists = db.terminals.find(t => t.serial_number.toLowerCase() === serial.toLowerCase());
    if (!exists) {
      const purchaseDate = row.purchase_date || new Date().toISOString().slice(0, 10);
      const warrantyEnd = new Date(purchaseDate);
      warrantyEnd.setFullYear(warrantyEnd.getFullYear() + 1);
      db.terminals.push({
        serial_number: serial,
        model: String(row.model || 'Feitian F20').trim(),
        batch_number: String(row.batch_number || 'LOT-IMPORT').trim(),
        purchase_date: purchaseDate,
        warranty_end_date: row.warranty_end_date || warrantyEnd.toISOString().slice(0, 10),
        partner_id: isPartnerRequest(req) ? req.user.partner_id : (Number(row.partner_id) || 1)
      });
      imported++;
    }
  });

  writeDB(db);
  res.json({ success: true, imported });
});

// 10. GESTION DES UTILISATEURS (Manager uniquement)
app.get('/api/users', requireRole('Manager'), (req, res) => {
  const db = readDB();
  res.json(db.users.map(({ password, ...safeUser }) => safeUser));
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`PosCare Backend running on port ${PORT}`);
});
