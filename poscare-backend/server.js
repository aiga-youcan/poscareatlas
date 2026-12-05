const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const xlsx = require('xlsx');

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({ storage: multer.memoryStorage() });
const DB_FILE = path.join(__dirname, 'db.json');

// Initialiser la base de données locale complète (db.json)
function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initialData = {
      users: [],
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
        { id: 1, name: 'Écran LCD Feitian F20', price: 350 },
        { id: 2, name: 'Batterie Li-ion 2600mAh', price: 150 },
        { id: 3, name: 'Lecteur SmartCard', price: 200 },
        { id: 4, name: 'Module Imprimante', price: 250 },
        { id: 5, name: 'Carte Mère F20', price: 800 }
      ],
      terminals: [],
      repair_requests: [],
      repairs: [],
      status_history: [],
      parts_used: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
    return initialData;
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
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
  if (!['Partner', 'Reception', 'Technician', 'Manager'].includes(userRole)) {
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

  const partner = db.partners.find(p => p.id === newUser.partner_id);
  res.status(201).json({
    id: newUser.id,
    name: newUser.name,
    email: newUser.email,
    role: newUser.role,
    partner_id: newUser.partner_id,
    partner_name: partner ? partner.name : null
  });
});

// 1. LOGIN RÉEL (Avec Rôle)
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const db = readDB();
  const user = db.users.find(u => u.email.toLowerCase() === (email || '').toLowerCase() && u.password === password);
  if (!user) {
    return res.status(401).json({ error: "Email ou Mot de passe incorrect !" });
  }
  const partner = db.partners.find(p => p.id === user.partner_id);
  res.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    partner_id: user.partner_id,
    partner_name: partner ? partner.name : null
  });
});

// 2. LISTES STANDARD (Problèmes, Pièces)
app.get('/api/metadata', (req, res) => {
  const db = readDB();
  res.json({ problems: db.problem_list, parts: db.part_list });
});

// 2.5 LISTE DE TOUS LES TERMINAUX
app.get('/api/terminals', (req, res) => {
  const { role, partner_id } = req.query;
  const db = readDB();
  let list = db.terminals;
  if (role === 'Partner' && partner_id) {
    list = list.filter(t => String(t.partner_id) === String(partner_id));
  }
  const enriched = list
    .sort((a, b) => a.serial_number.localeCompare(b.serial_number))
    .map(t => {
      const partner = db.partners.find(p => p.id === t.partner_id);
      const repairCount = db.repairs.filter(r => r.serial_number === t.serial_number).length;
      return {
        ...t,
        partner_name: partner ? partner.name : 'N/A',
        repair_count: repairCount,
        is_under_warranty: new Date(t.warranty_end_date) >= new Date()
      };
    });
  res.json(enriched);
});

// 3. FICHE TERMINAL COMPLÈTE
app.get('/api/terminals/:serial', (req, res) => {
  const { serial } = req.params;
  const db = readDB();
  const terminal = db.terminals.find(t => t.serial_number === serial);
  if (!terminal) {
    return res.status(404).json({ error: "Terminal introuvable dans la base !" });
  }
  const partner = db.partners.find(p => p.id === terminal.partner_id);
  const history = db.repairs
    .filter(r => r.serial_number === serial)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .map(r => {
      const prob = db.problem_list.find(pl => pl.id === r.reported_problem_id);
      return { ...r, problem_label: prob ? prob.label : 'Autre' };
    });

  res.json({
    ...terminal,
    partner_name: partner ? partner.name : 'N/A',
    is_under_warranty: new Date(terminal.warranty_end_date) >= new Date(),
    repair_history: history
  });
});

// 4. RÉCUPÉRER TOUTES LES RÉPARATIONS
app.get('/api/repairs', (req, res) => {
  const { role, partner_id } = req.query;
  const db = readDB();
  let enriched = db.repairs.map(r => {
    const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
    const p = db.partners.find(part => part.id === t.partner_id);
    const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
    return {
      ...r,
      model: t.model || 'Feitian F20',
      batch_number: t.batch_number || 'N/A',
      purchase_date: t.purchase_date,
      warranty_end_date: t.warranty_end_date,
      partner_id: t.partner_id,
      partner_name: p ? p.name : 'N/A',
      problem_label: pl ? pl.label : 'Diagnostic requis',
      is_under_warranty: t.warranty_end_date ? new Date(t.warranty_end_date) >= new Date() : true
    };
  });

  if (role === 'Partner' && partner_id) {
    enriched = enriched.filter(row => String(row.partner_id) === String(partner_id));
  }
  enriched.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  res.json(enriched);
});

// 5. DÉTAILS D'UNE RÉPARATION
app.get('/api/repairs/:id', (req, res) => {
  const { id } = req.params;
  const db = readDB();
  const r = db.repairs.find(rep => rep.id === id);
  if (!r) return res.status(404).json({ error: "Not found" });

  const t = db.terminals.find(term => term.serial_number === r.serial_number) || {};
  const p = db.partners.find(part => part.id === t.partner_id);
  const pl = db.problem_list.find(prob => prob.id === r.reported_problem_id);
  const statusHistory = db.status_history.filter(h => h.repair_id === id);
  const partsUsed = db.parts_used
    .filter(pu => pu.repair_id === id)
    .map(pu => {
      const pt = db.part_list.find(part => part.id === pu.part_id) || {};
      return { id: pu.id, quantity: pu.quantity, name: pt.name, price: pt.price };
    });

  res.json({
    ...r,
    model: t.model || 'Feitian F20',
    batch_number: t.batch_number,
    purchase_date: t.purchase_date,
    warranty_end_date: t.warranty_end_date,
    partner_name: p ? p.name : 'N/A',
    problem_label: pl ? pl.label : 'Diagnostic requis',
    is_under_warranty: t.warranty_end_date ? new Date(t.warranty_end_date) >= new Date() : true,
    status_history: statusHistory,
    parts_used: partsUsed
  });
});

// 6. CRÉER DEMANDE MULTI-TPE + DÉTECTION DÉJÀ RÉPARÉ
app.post('/api/requests', (req, res) => {
  const { partner_id, user_name, items } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "Ajoutez au moins un terminal !" });
  }

  const db = readDB();
  const requestId = `REQ-${Date.now().toString().slice(-6)}`;
  db.repair_requests.push({ id: requestId, partner_id: partner_id || 1, created_at: new Date().toISOString() });

  const createdRepairs = [];
  const nextYear = new Date();
  nextYear.setFullYear(nextYear.getFullYear() + 1);

  items.forEach((item, i) => {
    let term = db.terminals.find(t => t.serial_number === item.serial_number);
    if (!term) {
      term = {
        serial_number: item.serial_number,
        model: item.model || 'Feitian F20',
        partner_id: partner_id || 1,
        batch_number: item.batch_number || 'BATCH-2026-01',
        purchase_date: new Date().toISOString().split('T')[0],
        warranty_end_date: nextYear.toISOString().split('T')[0]
      };
      db.terminals.push(term);
    }

    const prevCount = db.repairs.filter(r => r.serial_number === item.serial_number).length;
    const isRepeat = prevCount > 0;
    const repairId = `REP-${Date.now().toString().slice(-5)}-${i + 1}`;

    db.repairs.push({
      id: repairId,
      request_id: requestId,
      serial_number: item.serial_number,
      reported_problem_id: item.problem_id || 1,
      technician_diagnosis: null,
      status: 'Submitted',
      is_repeat_repair: isRepeat,
      photo_url: item.photo_url || null,
      created_at: new Date().toISOString()
    });

    db.status_history.push({
      id: Date.now() + i,
      repair_id: repairId,
      old_status: null,
      new_status: 'Submitted',
      changed_by: user_name || 'Partner',
      changed_at: new Date().toISOString()
    });

    createdRepairs.push({ repairId, serial_number: item.serial_number, is_repeat_repair: isRepeat });
  });

  writeDB(db);
  res.status(201).json({ requestId, repairs: createdRepairs });
});

// 7. WORKFLOW 10 ÉTATS + TRAÇABILITÉ
app.put('/api/repairs/:id/transition', (req, res) => {
  const { id } = req.params;
  const { new_status, user_name, diagnosis, part_ids } = req.body;
  const db = readDB();

  const repair = db.repairs.find(r => r.id === id);
  if (!repair) return res.status(404).json({ error: "Repair introuvable" });

  const oldStatus = repair.status;
  repair.status = new_status;
  if (diagnosis !== undefined) repair.technician_diagnosis = diagnosis;

  if (part_ids && Array.isArray(part_ids)) {
    part_ids.forEach((partId, idx) => {
      db.parts_used.push({ id: Date.now() + idx, repair_id: id, part_id: partId, quantity: 1 });
    });
  }

  db.status_history.push({
    id: Date.now() + 99,
    repair_id: id,
    old_status: oldStatus,
    new_status: new_status,
    changed_by: user_name || 'System',
    changed_at: new Date().toISOString()
  });

  writeDB(db);
  res.json({ success: true, old_status: oldStatus, new_status });
});

// 8. STATISTIQUES MANAGER
app.get('/api/stats', (req, res) => {
  const db = readDB();
  const total_repairs = db.repairs.length;
  const repeat_repairs = db.repairs.filter(r => r.is_repeat_repair).length;

  const statusMap = {};
  db.repairs.forEach(r => {
    statusMap[r.status] = (statusMap[r.status] || 0) + 1;
  });
  const by_status = Object.entries(statusMap)
    .map(([status, count]) => ({ status, count }))
    .sort((a, b) => b.count - a.count);

  const partMap = {};
  db.parts_used.forEach(pu => {
    const pt = db.part_list.find(p => p.id === pu.part_id);
    if (pt) partMap[pt.name] = (partMap[pt.name] || 0) + pu.quantity;
  });
  const top_parts = Object.entries(partMap)
    .map(([name, total_used]) => ({ name, total_used }))
    .sort((a, b) => b.total_used - a.total_used)
    .slice(0, 5);

  res.json({ total_repairs, repeat_repairs, by_status, top_parts });
});

// 9. IMPORT EXCEL COMPLET
app.post('/api/import-excel', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Aucun fichier envoyé" });

  const db = readDB();
  const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);

  let importedCount = 0;
  let repeatCount = 0;
  const nextYear = new Date();
  nextYear.setFullYear(nextYear.getFullYear() + 8);

  rows.forEach((row, i) => {
    const serial = String(
      row['Serial'] || row['S/N'] || row['serial_number'] || row['Numero de serie'] || row['Numéro de série'] || ''
    ).trim();
    if (!serial) return;

    const model = String(row['Model'] || row['Modèle'] || row['modele'] || 'Feitian F20').trim();
    const partnerName = String(row['Partner'] || row['Client'] || row['Banque'] || 'Atlas Payments').trim();
    const batch = String(row['Batch'] || row['Lot'] || 'BATCH-IMPORT').trim();
    const rawStatus = String(row['Status'] || row['Statut'] || 'Closed').trim();
    const partName = String(row['Part'] || row['Piece'] || row['Pièce'] || '').trim();

    let partner = db.partners.find(p => p.name === partnerName);
    if (!partner) {
      partner = { id: db.partners.length + 1, name: partnerName };
      db.partners.push(partner);
    }

    let term = db.terminals.find(t => t.serial_number === serial);
    if (!term) {
      term = {
        serial_number: serial,
        model,
        partner_id: partner.id,
        batch_number: batch,
        purchase_date: new Date().toISOString().split('T')[0],
        warranty_end_date: nextYear.toISOString().split('T')[0]
      };
      db.terminals.push(term);
    }

    const prevCount = db.repairs.filter(r => r.serial_number === serial).length;
    const isRepeat = prevCount > 0;
    if (isRepeat) repeatCount++;

    const reqId = `IMP-${Date.now().toString().slice(-5)}`;
    const repairId = `REP-IMP-${Date.now().toString().slice(-4)}-${i}`;

    db.repairs.push({
      id: repairId,
      request_id: reqId,
      serial_number: serial,
      reported_problem_id: 1,
      technician_diagnosis: String(row['Problem'] || row['Panne'] || row['Diagnostic'] || 'Import Excel'),
      status: rawStatus,
      is_repeat_repair: isRepeat,
      created_at: new Date().toISOString()
    });

    if (partName) {
      const foundPart = db.part_list.find(p => p.name.toLowerCase().includes(partName.toLowerCase()));
      if (foundPart) {
        db.parts_used.push({ id: Date.now() + i, repair_id: repairId, part_id: foundPart.id, quantity: 1 });
      }
    }

    db.status_history.push({
      id: Date.now() + i + 500,
      repair_id: repairId,
      old_status: null,
      new_status: rawStatus,
      changed_by: 'Excel Import',
      changed_at: new Date().toISOString()
    });

    importedCount++;
  });

  writeDB(db);
  res.json({ success: true, imported: importedCount, repeats: repeatCount });
});

app.listen(5000, '0.0.0.0', () => {
  console.log('🚀 POS Care Backend Pro (100% Local) khddam f http://localhost:5000');
});