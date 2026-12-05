import React, { useState, useEffect, useMemo } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, TextInput,
  StatusBar, Modal, ActivityIndicator, StyleSheet
} from "react-native";
import { Ionicons } from '@expo/vector-icons';

const API_BASE = "http://localhost:5000/api";

const C = {
  bg: "#F5F7FA", white: "#FFFFFF", ink: "#172033", muted: "#8791A3",
  line: "#EAEFF4", blue: "#4263EB", blueSoft: "#EDF1FF", green: "#159B72",
  greenSoft: "#E6F7F0", orange: "#D98A27", orangeSoft: "#FFF4E4",
  purple: "#8764D9", purpleSoft: "#F2EDFF", red: "#E03131", redSoft: "#FFF5F5"
};

export default function App() {
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState("partner@atlas.ma");
  const [password, setPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState("");
  const [isRegistering, setIsRegistering] = useState(false);
  const [registerName, setRegisterName] = useState("");
  const [registerEmail, setRegisterEmail] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerRole, setRegisterRole] = useState("Technician");
  const [partnerName, setPartnerName] = useState("");

  const [activeTab, setActiveTab] = useState("Repairs");
  const [repairs, setRepairs] = useState([]);
  const [allTerminals, setAllTerminals] = useState([]);
  const [metadata, setMetadata] = useState({ problems: [], parts: [] });
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");

  const [selectedRepair, setSelectedRepair] = useState(null);
  const [diagText, setDiagText] = useState("");
  const [selectedParts, setSelectedParts] = useState([]);

  const [termSerialQuery, setTermSerialQuery] = useState("");
  const [terminalInfo, setTerminalInfo] = useState(null);
  const [termLoading, setTermLoading] = useState(false);

  const [reqModal, setReqModal] = useState(false);
  const [notifModal, setNotifModal] = useState(false);
  const [reqItems, setReqItems] = useState([
    { serial_number: "", model: "Feitian F20", batch_number: "BATCH-2026-A", problem_id: 1, photo_url: "" }
  ]);

  const handleLogin = async (overrideEmail) => {
    const loginEmail = (overrideEmail || email).trim();
    setAuthLoading(true);
    setAuthError("");
    try {
      const res = await fetch(`${API_BASE}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: loginEmail, password })
      });
      const data = await res.json();
      if (res.ok) {
        setUser(data);
        setActiveTab("Repairs");
      } else {
        setAuthError(data.error || "Email ou Mot de passe incorrect !");
      }
    } catch (e) {
      setAuthError("Erreur Serveur: Vérifiez que le Backend tourne sur le port 5000 !");
    } finally {
      setAuthLoading(false);
    }
  };

  const handleRegister = async () => {
    setAuthLoading(true);
    setAuthError("");
    try {
      const res = await fetch(`${API_BASE}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: registerName.trim(),
          email: registerEmail.trim(),
          password: registerPassword,
          role: registerRole,
          partner_name: registerRole === "Partner" ? partnerName.trim() : undefined
        })
      });
      const data = await res.json();
      if (res.ok) {
        setUser(data);
        setActiveTab("Repairs");
      } else {
        setAuthError(data.error || "Impossible de créer le compte.");
      }
    } catch (e) {
      setAuthError("Erreur Serveur: Vérifiez que le Backend tourne sur le port 5000 !");
    } finally {
      setAuthLoading(false);
    }
  };

  const loadData = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const metaRes = await fetch(`${API_BASE}/metadata`);
      const metaData = await metaRes.json();
      setMetadata(metaData);

      const query = user.role === "Partner" ? `?role=Partner&partner_id=${user.partner_id}` : "";
      const repRes = await fetch(`${API_BASE}/repairs${query}`);
      const repData = await repRes.json();
      if (Array.isArray(repData)) setRepairs(repData);

      const termListRes = await fetch(`${API_BASE}/terminals${query}`);
      const termListData = await termListRes.json();
      if (Array.isArray(termListData)) setAllTerminals(termListData);

      if (user.role === "Manager") {
        const stRes = await fetch(`${API_BASE}/stats`);
        const stData = await stRes.json();
        setStats(stData);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user) loadData();
  }, [user]);

  // GÉNÉRATION DES NOTIFICATIONS RÉELLES PAR RÔLE
  const notificationsList = useMemo(() => {
    if (!user) return [];
    const list = [];

    repairs.forEach((r) => {
      if (user.role === "Reception" && r.status === "Submitted") {
        list.push({ id: r.id, title: "Nouvelle demande reçue", desc: `${r.model} (${r.serial_number}) attend la réception.`, type: "info" });
      }
      if (user.role === "Reception" && r.status === "Ready to ship") {
        list.push({ id: r.id, title: "Prêt pour expédition", desc: `${r.model} (${r.serial_number}) est prêt à être expédié.`, type: "success" });
      }
      if (user.role === "Technician" && r.status === "Received") {
        list.push({ id: r.id, title: "À diagnostiquer", desc: `${r.model} (${r.serial_number}) reçu à l'atelier.`, type: "info" });
      }
      if (user.role === "Partner" && r.status === "Awaiting approval") {
        list.push({ id: r.id, title: "Devis en attente d'accord", desc: `Validation requise pour ${r.model} (${r.serial_number}).`, type: "warning" });
      }
      if (user.role === "Partner" && r.status === "Shipped") {
        list.push({ id: r.id, title: "Terminal expédié", desc: `${r.model} (${r.serial_number}) est en route. Confirmez la réception.`, type: "success" });
      }
      if ((user.role === "Technician" || user.role === "Manager") && r.is_repeat_repair && r.status !== "Closed") {
        list.push({ id: r.id, title: "⚠️ Alerte Répétition", desc: `Le TPE ${r.serial_number} a déjà été réparé auparavant !`, type: "danger" });
      }
    });

    return list;
  }, [repairs, user]);

  const openRepairDetails = async (repairId) => {
    try {
      const res = await fetch(`${API_BASE}/repairs/${repairId}`);
      const data = await res.json();
      if (res.ok) {
        setSelectedRepair(data);
        setDiagText(data.technician_diagnosis || "");
        setSelectedParts([]);
      }
    } catch (e) {
      alert("Impossible de charger les détails");
    }
  };

  const handleTransition = async (newStatus, includeTechData = false) => {
    if (!selectedRepair) return;
    try {
      const body = {
        new_status: newStatus,
        user_name: `${user.name} (${user.role})`
      };
      if (includeTechData) {
        body.diagnosis = diagText;
        body.part_ids = selectedParts;
      }

      const res = await fetch(`${API_BASE}/repairs/${selectedRepair.id}/transition`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (res.ok) {
        await openRepairDetails(selectedRepair.id);
        await loadData();
        alert(`✅ Statut mis à jour : ${newStatus}`);
      }
    } catch (e) {
      alert("Échec de la mise à jour");
    }
  };

  const handleCreateRequest = async () => {
    const validItems = reqItems.filter(it => it.serial_number.trim() !== "");
    if (validItems.length === 0) {
      return alert("Entrez au moins un Numéro de Série !");
    }
    try {
      const res = await fetch(`${API_BASE}/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partner_id: user.partner_id,
          user_name: user.name,
          items: validItems
        })
      });
      const data = await res.json();
      if (res.ok) {
        const repeatCount = data.repairs.filter(r => r.is_repeat_repair).length;
        setReqModal(false);
        setReqItems([{ serial_number: "", model: "Feitian F20", batch_number: "BATCH-2026-A", problem_id: 1, photo_url: "" }]);
        await loadData();
        if (repeatCount > 0) {
          alert(`⚠️ Alerte Répétition ! Demande ${data.requestId} créée. ATTENTION : ${repeatCount} terminal(aux) ont déjà été réparés auparavant !`);
        } else {
          alert(`✅ Succès : Demande ${data.requestId} envoyée avec ${validItems.length} terminal(aux).`);
        }
      }
    } catch (e) {
      alert("Erreur lors de l'envoi");
    }
  };

  const handleSearchTerminal = async (customSerial) => {
    const sn = (customSerial || termSerialQuery).trim();
    if (!sn) {
      setTerminalInfo(null);
      return;
    }
    setTermLoading(true);
    setTerminalInfo(null);
    try {
      const res = await fetch(`${API_BASE}/terminals/${sn}`);
      const data = await res.json();
      if (res.ok) {
        setTerminalInfo(data);
      } else {
        alert(data.error || "Terminal non trouvé");
      }
    } catch (e) {
      alert("Erreur serveur");
    } finally {
      setTermLoading(false);
    }
  };

  const handleExcelUpload = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".xlsx,.xls,.csv";
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const formData = new FormData();
      formData.append("file", file);
      try {
        const res = await fetch(`${API_BASE}/import-excel`, {
          method: "POST",
          body: formData
        });
        const data = await res.json();
        if (res.ok) {
          await loadData();
          alert(`✅ Import réussi : ${data.imported} TPE importés (${data.repeats} répétitions détectées) !`);
        } else {
          alert(`⚠️ Erreur : ${data.error}`);
        }
      } catch (err) {
        alert("Erreur lors de l'envoi du fichier Excel");
      }
    };
    input.click();
  };

  const getStatusBadge = (status) => {
    if (["Closed", "Shipped"].includes(status)) return { bg: C.greenSoft, color: C.green };
    if (["Repairing", "QC check"].includes(status)) return { bg: C.purpleSoft, color: C.purple };
    if (["Ready to ship", "Received"].includes(status)) return { bg: C.blueSoft, color: C.blue };
    if (["Diagnosing", "Awaiting approval"].includes(status)) return { bg: C.orangeSoft, color: C.orange };
    if (status === "No fault / scrap") return { bg: C.redSoft, color: C.red };
    return { bg: "#F0F2F5", color: "#687386" };
  };

  const filteredRepairs = useMemo(() => {
    return repairs.filter(r => {
      const q = search.toLowerCase();
      const matchSearch = r.id.toLowerCase().includes(q) || r.serial_number.toLowerCase().includes(q) || r.model.toLowerCase().includes(q);
      const matchStatus = statusFilter === "All" || r.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [repairs, search, statusFilter]);

  if (!user) {
    return (
      <View style={styles.phoneWrapper}>
        <View style={[styles.container, { justifyContent: "center", padding: 24 }]}>
          <View style={{ alignItems: "center", marginBottom: 32 }}>
            <View style={[styles.logoBox, { width: 56, height: 56, borderRadius: 18, marginBottom: 12 }]}>
              <Ionicons name="flash" size={28} color="#FFF" />
            </View>
            <Text style={{ fontSize: 26, fontWeight: "900", color: C.ink }}>POS Care</Text>
            <Text style={{ fontSize: 11, fontWeight: "700", color: C.muted, letterSpacing: 1.5, marginTop: 4 }}>
              FEITIAN REPAIR MANAGEMENT
            </Text>
          </View>

          <View style={styles.card}>
            {isRegistering ? (
              <>
                <Text style={styles.label}>NOM COMPLET</Text>
                <TextInput value={registerName} onChangeText={setRegisterName} style={styles.input} autoCapitalize="words" />

                <Text style={styles.label}>EMAIL</Text>
                <TextInput value={registerEmail} onChangeText={setRegisterEmail} style={styles.input} autoCapitalize="none" keyboardType="email-address" />

                <Text style={styles.label}>MOT DE PASSE</Text>
                <TextInput value={registerPassword} onChangeText={setRegisterPassword} style={styles.input} secureTextEntry />

                <Text style={styles.label}>RÔLE</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
                  {["Partner", "Reception", "Technician", "Manager"].map((role) => (
                    <TouchableOpacity
                      key={role}
                      style={[styles.quickRoleBtn, registerRole === role && { backgroundColor: C.blue }]}
                      onPress={() => setRegisterRole(role)}
                    >
                      <Text style={{ fontSize: 11, fontWeight: "800", color: registerRole === role ? C.white : C.blue }}>
                        {role}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {registerRole === "Partner" ? (
                  <>
                    <Text style={styles.label}>NOM DU PARTENAIRE</Text>
                    <TextInput value={partnerName} onChangeText={setPartnerName} style={styles.input} />
                  </>
                ) : null}
              </>
            ) : (
              <>
                <Text style={styles.label}>EMAIL</Text>
                <TextInput value={email} onChangeText={setEmail} style={styles.input} autoCapitalize="none" />

                <Text style={styles.label}>MOT DE PASSE</Text>
                <TextInput value={password} onChangeText={setPassword} style={styles.input} secureTextEntry />
              </>
            )}

            {authError ? (
              <Text style={{ color: C.red, fontSize: 12, fontWeight: "700", marginBottom: 10, textAlign: "center" }}>
                ⚠️ {authError}
              </Text>
            ) : null}

            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={isRegistering ? handleRegister : () => handleLogin()}
              disabled={authLoading}
            >
              <Text style={styles.primaryBtnText}>
                {authLoading ? (isRegistering ? "Inscription..." : "Connexion...") : (isRegistering ? "S'inscrire" : "Se connecter")}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.quickRoleBtn, { alignSelf: "center", marginTop: 10 }]}
              onPress={() => { setIsRegistering(!isRegistering); setAuthError(""); }}
            >
              <Text style={{ fontSize: 11, fontWeight: "800", color: C.blue }}>
                {isRegistering ? "Déjà inscrit ? Se connecter" : "Pas encore de compte ? S'inscrire"}
              </Text>
            </TouchableOpacity>
          </View>

          {!isRegistering ? (
            <>
              <Text style={{ textAlign: "center", fontSize: 11, fontWeight: "700", color: C.muted, marginVertical: 14 }}>
                ACCÈS RAPIDE (DÉMO PAR RÔLE) :
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                {[
                  { label: "Partner", mail: "partner@poscare.ma" },
                  { label: "Reception", mail: "reception@poscare.ma" },
                  { label: "Technician", mail: "tech@poscare.ma" },
                  { label: "Manager", mail: "admin@poscare.ma" },
                ].map((acc) => (
                  <TouchableOpacity
                    key={acc.label}
                    style={styles.quickRoleBtn}
                    onPress={() => { setEmail(acc.mail); handleLogin(acc.mail); }}
                  >
                    <Text style={{ fontSize: 11, fontWeight: "800", color: C.blue }}>{acc.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.phoneWrapper}>
      <View style={styles.container}>
        <StatusBar barStyle="dark-content" backgroundColor={C.bg} />

        {/* HEADER + BADGE NOTIFICATION CLIQUABLE */}
        <View style={styles.header}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={styles.logoBox}>
              <Ionicons name="flash" size={20} color="#FFF" />
            </View>
            <View style={{ marginLeft: 10 }}>
              <Text style={styles.appTitle}>POS Care</Text>
              <Text style={styles.appSubtitle}>{user.name} • {user.role.toUpperCase()}</Text>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <TouchableOpacity style={styles.notifBadge} onPress={() => setNotifModal(true)}>
              <Ionicons name="notifications" size={14} color={C.orange} />
              <Text style={{ fontSize: 11, fontWeight: "900", color: C.orange, marginLeft: 4 }}>
                {notificationsList.length}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => { setUser(null); setSelectedRepair(null); }} style={styles.logoutIconBtn}>
              <Ionicons name="log-out-outline" size={20} color={C.red} />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, paddingBottom: 100 }} showsVerticalScrollIndicator={false}>
          {loading ? (
            <ActivityIndicator size="large" color={C.blue} style={{ marginTop: 40 }} />
          ) : activeTab === "Terminals" ? (
            /* ONGLET TERMINALS : RECHERCHE + LISTE COMPLÈTE */
            <View>
              <Text style={styles.pageTitle}>Terminaux & Garantie</Text>
              <View style={styles.searchRow}>
                <TextInput
                  value={termSerialQuery}
                  onChangeText={(txt) => {
                    setTermSerialQuery(txt);
                    if (txt.trim() === "") setTerminalInfo(null);
                  }}
                  placeholder="Rechercher S/N (ex: SN-99001)..."
                  style={[styles.input, { flex: 1, marginBottom: 0 }]}
                />
                <TouchableOpacity style={styles.scanBtn} onPress={() => handleSearchTerminal()}>
                  <Ionicons name="barcode-outline" size={22} color="#FFF" />
                </TouchableOpacity>
              </View>

              {termLoading && <ActivityIndicator color={C.blue} />}

              {terminalInfo ? (
                <View>
                  <TouchableOpacity
                    onPress={() => { setTerminalInfo(null); setTermSerialQuery(""); }}
                    style={{ flexDirection: "row", alignItems: "center", marginBottom: 12 }}
                  >
                    <Ionicons name="arrow-back" size={16} color={C.blue} />
                    <Text style={{ fontSize: 12, fontWeight: "800", color: C.blue, marginLeft: 6 }}>
                      Retour à la liste des terminaux
                    </Text>
                  </TouchableOpacity>

                  <View style={styles.card}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <Text style={{ fontSize: 18, fontWeight: "900", color: C.ink }}>{terminalInfo.model}</Text>
                      <View style={[styles.badge, { backgroundColor: terminalInfo.is_under_warranty ? C.greenSoft : C.redSoft }]}>
                        <Text style={[styles.badgeText, { color: terminalInfo.is_under_warranty ? C.green : C.red }]}>
                          {terminalInfo.is_under_warranty ? "Sous Garantie" : "Hors Garantie"}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.metaText}>S/N : {terminalInfo.serial_number}</Text>
                    <Text style={styles.metaText}>Batch / Lot : {terminalInfo.batch_number || "N/A"}</Text>
                    <Text style={styles.metaText}>Partner : {terminalInfo.partner_name}</Text>
                    <Text style={styles.metaText}>Date d'achat : {terminalInfo.purchase_date ? new Date(terminalInfo.purchase_date).toLocaleDateString() : "N/A"}</Text>
                    <Text style={styles.metaText}>Fin Garantie : {new Date(terminalInfo.warranty_end_date).toLocaleDateString()}</Text>
                  </View>

                  <Text style={[styles.sectionTitle, { marginTop: 10 }]}>
                    Historique des visites ({terminalInfo.repair_history.length})
                  </Text>
                  {terminalInfo.repair_history.length === 0 ? (
                    <Text style={styles.emptyText}>Aucune réparation enregistrée pour ce terminal.</Text>
                  ) : (
                    terminalInfo.repair_history.map((h) => (
                      <View key={h.id} style={styles.card}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                          <Text style={{ fontWeight: "800", color: C.ink }}>{h.id}</Text>
                          <Text style={{ fontSize: 11, fontWeight: "700", color: C.blue }}>{h.status}</Text>
                        </View>
                        <Text style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>Problème : {h.problem_label}</Text>
                        <Text style={{ fontSize: 10, color: C.muted, marginTop: 4 }}>{new Date(h.created_at).toLocaleDateString()}</Text>
                      </View>
                    ))
                  )}
                </View>
              ) : (
                <View>
                  <Text style={[styles.sectionTitle, { marginTop: 6 }]}>
                    Tous les Terminaux ({allTerminals.length})
                  </Text>
                  {allTerminals.length === 0 ? (
                    <Text style={styles.emptyText}>Aucun terminal enregistré.</Text>
                  ) : (
                    allTerminals.map((t) => (
                      <TouchableOpacity
                        key={t.serial_number}
                        style={styles.card}
                        onPress={() => {
                          setTermSerialQuery(t.serial_number);
                          handleSearchTerminal(t.serial_number);
                        }}
                      >
                        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                          <Text style={{ fontSize: 15, fontWeight: "900", color: C.ink }}>{t.serial_number}</Text>
                          <View style={[styles.badge, { backgroundColor: t.is_under_warranty ? C.greenSoft : C.redSoft }]}>
                            <Text style={[styles.badgeText, { color: t.is_under_warranty ? C.green : C.red }]}>
                              {t.is_under_warranty ? "Sous Garantie" : "Hors Garantie"}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.metaText}>{t.model} • Lot : {t.batch_number || "N/A"}</Text>
                        <Text style={styles.metaText}>Partner : {t.partner_name} • Visites : {t.repair_count}</Text>
                      </TouchableOpacity>
                    ))
                  )}
                </View>
              )}
            </View>
          ) : activeTab === "Stats" && user.role === "Manager" ? (
            <View>
              <Text style={styles.pageTitle}>Statistiques & Import</Text>

              <TouchableOpacity
                style={[styles.primaryBtn, { marginBottom: 16, flexDirection: "row", justifyContent: "center", gap: 8 }]}
                onPress={handleExcelUpload}
              >
                <Ionicons name="cloud-upload-outline" size={18} color="#FFF" />
                <Text style={styles.primaryBtnText}>Importer un fichier Excel (.xlsx)</Text>
              </TouchableOpacity>

              {stats && (
                <View>
                  <View style={{ flexDirection: "row", gap: 12, marginBottom: 16 }}>
                    <View style={[styles.card, { flex: 1, marginBottom: 0 }]}>
                      <Text style={{ fontSize: 26, fontWeight: "900", color: C.ink }}>{stats.total_repairs}</Text>
                      <Text style={{ fontSize: 11, color: C.muted, fontWeight: "700" }}>Total Réparations</Text>
                    </View>
                    <View style={[styles.card, { flex: 1, marginBottom: 0, borderColor: C.red }]}>
                      <Text style={{ fontSize: 26, fontWeight: "900", color: C.red }}>{stats.repeat_repairs}</Text>
                      <Text style={{ fontSize: 11, color: C.red, fontWeight: "700" }}>TPE Déjà Réparés</Text>
                    </View>
                  </View>

                  <View style={styles.card}>
                    <Text style={styles.sectionTitle}>Répartition par Statut</Text>
                    {stats.by_status.map((st, idx) => (
                      <View key={idx} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line }}>
                        <Text style={{ fontSize: 12, fontWeight: "700", color: C.ink }}>{st.status}</Text>
                        <Text style={{ fontSize: 12, fontWeight: "900", color: C.blue }}>{st.count}</Text>
                      </View>
                    ))}
                  </View>

                  <View style={styles.card}>
                    <Text style={styles.sectionTitle}>Pièces les plus remplacées</Text>
                    {stats.top_parts.length === 0 ? (
                      <Text style={styles.metaText}>Aucune pièce utilisée pour le moment.</Text>
                    ) : (
                      stats.top_parts.map((pt, idx) => (
                        <View key={idx} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line }}>
                          <Text style={{ fontSize: 12, fontWeight: "700", color: C.ink }}>{pt.name}</Text>
                          <Text style={{ fontSize: 12, fontWeight: "900", color: C.blue }}>{pt.total_used}x</Text>
                        </View>
                      ))
                    )}
                  </View>
                </View>
              )}
            </View>
          ) : selectedRepair ? (
            <View>
              <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 16 }}>
                <TouchableOpacity onPress={() => setSelectedRepair(null)} style={styles.backBtn}>
                  <Ionicons name="chevron-back" size={20} color={C.ink} />
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 17, fontWeight: "900", color: C.ink }}>{selectedRepair.id}</Text>
                  <Text style={{ fontSize: 11, color: C.muted }}>{selectedRepair.partner_name}</Text>
                </View>
                <View style={[styles.badge, { backgroundColor: getStatusBadge(selectedRepair.status).bg }]}>
                  <Text style={[styles.badgeText, { color: getStatusBadge(selectedRepair.status).color }]}>
                    {selectedRepair.status}
                  </Text>
                </View>
              </View>

              {selectedRepair.is_repeat_repair && (
                <View style={styles.alertBanner}>
                  <Ionicons name="warning" size={20} color={C.red} />
                  <View style={{ marginLeft: 10, flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: "900", color: C.red }}>ALERTE : TERMINAL DÉJÀ RÉPARÉ !</Text>
                    <Text style={{ fontSize: 11, color: C.red }}>Ce numéro de série a déjà eu une visite précédente.</Text>
                  </View>
                </View>
              )}

              <View style={styles.card}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={{ fontSize: 16, fontWeight: "900", color: C.ink }}>{selectedRepair.model}</Text>
                  <View style={[styles.badge, { backgroundColor: selectedRepair.is_under_warranty ? C.greenSoft : C.orangeSoft }]}>
                    <Text style={[styles.badgeText, { color: selectedRepair.is_under_warranty ? C.green : C.orange }]}>
                      {selectedRepair.is_under_warranty ? "Sous Garantie" : "Hors Garantie"}
                    </Text>
                  </View>
                </View>
                <Text style={styles.metaText}>S/N : {selectedRepair.serial_number} • Lot : {selectedRepair.batch_number || "N/A"}</Text>
                <Text style={styles.metaText}>Problème déclaré : {selectedRepair.problem_label}</Text>
                {selectedRepair.photo_url ? (
                  <Text style={{ fontSize: 11, color: C.blue, marginTop: 4 }}>📷 Photo jointe : {selectedRepair.photo_url}</Text>
                ) : null}
              </View>

              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Actions autorisées ({user.role})</Text>

                {user.role === "Reception" && selectedRepair.status === "Submitted" && (
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => handleTransition("Received")}>
                    <Text style={styles.primaryBtnText}>Confirmer la réception (Received)</Text>
                  </TouchableOpacity>
                )}
                {user.role === "Reception" && selectedRepair.status === "Ready to ship" && (
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => handleTransition("Shipped")}>
                    <Text style={styles.primaryBtnText}>Expédier au partenaire (Shipped)</Text>
                  </TouchableOpacity>
                )}

                {user.role === "Technician" && selectedRepair.status === "Received" && (
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => handleTransition("Diagnosing")}>
                    <Text style={styles.primaryBtnText}>Démarrer le diagnostic (Diagnosing)</Text>
                  </TouchableOpacity>
                )}

                {user.role === "Technician" && selectedRepair.status === "Diagnosing" && (
                  <View>
                    <View style={{ backgroundColor: selectedRepair.is_under_warranty ? C.greenSoft : C.orangeSoft, padding: 10, borderRadius: 10, marginBottom: 12 }}>
                      <Text style={{ fontSize: 11, fontWeight: "800", color: selectedRepair.is_under_warranty ? C.green : C.orange }}>
                        {selectedRepair.is_under_warranty
                          ? "ℹ️ Terminal Sous Garantie : Réparation directe sans accord client."
                          : "⚠️ Terminal Hors Garantie : Si des pièces sont nécessaires, demandez l'accord."}
                      </Text>
                    </View>

                    <Text style={styles.label}>NOTES DE DIAGNOSTIC :</Text>
                    <TextInput
                      value={diagText}
                      onChangeText={setDiagText}
                      placeholder="Ex: Carte mère oxydée, écran fissuré..."
                      style={styles.input}
                    />
                    <Text style={styles.label}>PIÈCES À REMPLACER (LISTE STANDARD) :</Text>
                    {metadata.parts.map((pt) => {
                      const active = selectedParts.includes(pt.id);
                      return (
                        <TouchableOpacity
                          key={pt.id}
                          onPress={() => setSelectedParts(active ? selectedParts.filter(id => id !== pt.id) : [...selectedParts, pt.id])}
                          style={[styles.partSelectRow, active && { borderColor: C.blue, backgroundColor: C.blueSoft }]}
                        >
                          <Text style={{ fontSize: 12, fontWeight: "700", color: C.ink }}>{pt.name}</Text>
                          <Ionicons name={active ? "checkbox" : "square-outline"} size={18} color={active ? C.blue : C.muted} />
                        </TouchableOpacity>
                      );
                    })}

                    <View style={{ gap: 8, marginTop: 12 }}>
                      <TouchableOpacity style={styles.primaryBtn} onPress={() => handleTransition("Repairing", true)}>
                        <Text style={styles.primaryBtnText}>Lancer Réparation (Repairing)</Text>
                      </TouchableOpacity>
                      {!selectedRepair.is_under_warranty && (
                        <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: C.orange }]} onPress={() => handleTransition("Awaiting approval", true)}>
                          <Text style={styles.primaryBtnText}>Demander Accord Client (Awaiting approval)</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: C.muted }]} onPress={() => handleTransition("No fault / scrap", true)}>
                        <Text style={styles.primaryBtnText}>Aucun défaut / Irréparable (No fault / scrap)</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {user.role === "Technician" && selectedRepair.status === "Repairing" && (
                  <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: C.purple }]} onPress={() => handleTransition("QC check")}>
                    <Text style={styles.primaryBtnText}>Envoyer au Contrôle Qualité (QC check)</Text>
                  </TouchableOpacity>
                )}

                {user.role === "Technician" && selectedRepair.status === "QC check" && (
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <TouchableOpacity style={[styles.primaryBtn, { flex: 1, backgroundColor: C.green }]} onPress={() => handleTransition("Ready to ship")}>
                      <Text style={styles.primaryBtnText}>QC Pass → Ready to ship</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.primaryBtn, { flex: 1, backgroundColor: C.red }]} onPress={() => handleTransition("Repairing")}>
                      <Text style={styles.primaryBtnText}>QC Fail → Repairing</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {user.role === "Technician" && selectedRepair.status === "No fault / scrap" && (
                  <TouchableOpacity style={styles.primaryBtn} onPress={() => handleTransition("Ready to ship")}>
                    <Text style={styles.primaryBtnText}>Préparer pour retour (Ready to ship)</Text>
                  </TouchableOpacity>
                )}

                {(user.role === "Partner" || user.role === "Manager") && selectedRepair.status === "Awaiting approval" && (
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <TouchableOpacity style={[styles.primaryBtn, { flex: 1, backgroundColor: C.green }]} onPress={() => handleTransition("Repairing")}>
                      <Text style={styles.primaryBtnText}>Approuver (Repairing)</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.primaryBtn, { flex: 1, backgroundColor: C.red }]} onPress={() => handleTransition("Ready to ship")}>
                      <Text style={styles.primaryBtnText}>Refuser (Ready to ship)</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {user.role === "Partner" && selectedRepair.status === "Shipped" && (
                  <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: C.green }]} onPress={() => handleTransition("Closed")}>
                    <Text style={styles.primaryBtnText}>Confirmer réception finale (Closed)</Text>
                  </TouchableOpacity>
                )}

                {selectedRepair.status === "Closed" && (
                  <Text style={{ fontSize: 12, color: C.green, fontWeight: "700" }}>✅ Dossier clôturé.</Text>
                )}
              </View>

              {selectedRepair.parts_used && selectedRepair.parts_used.length > 0 && (
                <View style={styles.card}>
                  <Text style={styles.sectionTitle}>Pièces remplacées</Text>
                  {selectedRepair.parts_used.map((p, i) => (
                    <Text key={i} style={styles.metaText}>• {p.name} (x{p.quantity})</Text>
                  ))}
                </View>
              )}

              <View style={styles.card}>
                <Text style={styles.sectionTitle}>Traçabilité & Historique</Text>
                {selectedRepair.status_history && selectedRepair.status_history.map((h, i) => (
                  <View key={i} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line }}>
                    <Text style={{ fontSize: 12, fontWeight: "800", color: C.ink }}>
                      {h.old_status ? `${h.old_status} → ` : ""}{h.new_status}
                    </Text>
                    <Text style={{ fontSize: 10, color: C.muted, marginTop: 2 }}>
                      Par {h.changed_by} • {new Date(h.changed_at).toLocaleString()}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : (
            <View>
              <View style={styles.searchBox}>
                <Ionicons name="search" size={18} color={C.muted} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Rechercher S/N, Modèle, ID..."
                  style={{ flex: 1, marginLeft: 10, fontSize: 13 }}
                />
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }}>
                {["All", "Submitted", "Received", "Diagnosing", "Awaiting approval", "Repairing", "QC check", "Ready to ship", "Shipped", "Closed", "No fault / scrap"].map((st) => (
                  <TouchableOpacity
                    key={st}
                    onPress={() => setStatusFilter(st)}
                    style={[styles.filterChip, statusFilter === st && { backgroundColor: C.ink, borderColor: C.ink }]}
                  >
                    <Text style={[styles.filterText, statusFilter === st && { color: "#FFF" }]}>{st}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {filteredRepairs.length === 0 ? (
                <Text style={styles.emptyText}>Aucune réparation trouvée.</Text>
              ) : (
                filteredRepairs.map((r) => (
                  <TouchableOpacity key={r.id} style={styles.card} onPress={() => openRepairDetails(r.id)}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                      <Text style={{ fontSize: 14, fontWeight: "900", color: C.ink }}>{r.model}</Text>
                      <View style={[styles.badge, { backgroundColor: getStatusBadge(r.status).bg }]}>
                        <Text style={[styles.badgeText, { color: getStatusBadge(r.status).color }]}>{r.status}</Text>
                      </View>
                    </View>
                    <Text style={styles.metaText}>S/N: {r.serial_number} • {r.partner_name}</Text>
                    <Text style={{ fontSize: 11, color: C.ink, marginTop: 4 }}>{r.problem_label}</Text>
                    {r.is_repeat_repair && (
                      <View style={{ flexDirection: "row", alignItems: "center", marginTop: 8 }}>
                        <Ionicons name="warning" size={14} color={C.red} />
                        <Text style={{ fontSize: 10, fontWeight: "800", color: C.red, marginLeft: 4 }}>
                          Déjà réparé auparavant
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                ))
              )}
            </View>
          )}
        </ScrollView>

        {user.role === "Partner" && !selectedRepair && activeTab === "Repairs" && (
          <TouchableOpacity style={styles.fabBtn} onPress={() => setReqModal(true)}>
            <Ionicons name="add" size={26} color="#FFF" />
          </TouchableOpacity>
        )}

        {/* MODAL NOUVELLE DEMANDE MULTI-TPE */}
        <Modal visible={reqModal} transparent animationType="slide">
          <View style={styles.modalOverlay}>
            <View style={[styles.modalContent, { maxHeight: "85%" }]}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
                <Text style={{ fontSize: 18, fontWeight: "900", color: C.ink }}>Nouvelle Demande (Multi-TPE)</Text>
                <TouchableOpacity onPress={() => setReqModal(false)}>
                  <Ionicons name="close" size={22} color={C.ink} />
                </TouchableOpacity>
              </View>

              <ScrollView showsVerticalScrollIndicator={false}>
                {reqItems.map((item, idx) => (
                  <View key={idx} style={{ backgroundColor: C.bg, padding: 12, borderRadius: 12, marginBottom: 12 }}>
                    <Text style={{ fontSize: 12, fontWeight: "800", color: C.blue, marginBottom: 8 }}>Terminal #{idx + 1}</Text>
                    <TextInput
                      value={item.serial_number}
                      onChangeText={(val) => {
                        const copy = [...reqItems];
                        copy[idx].serial_number = val;
                        setReqItems(copy);
                      }}
                      placeholder="Numéro de Série (ex: SN-88500)"
                      style={styles.input}
                    />
                    <TextInput
                      value={item.model}
                      onChangeText={(val) => {
                        const copy = [...reqItems];
                        copy[idx].model = val;
                        setReqItems(copy);
                      }}
                      placeholder="Modèle (ex: Feitian F20)"
                      style={styles.input}
                    />
                    <TextInput
                      value={item.batch_number}
                      onChangeText={(val) => {
                        const copy = [...reqItems];
                        copy[idx].batch_number = val;
                        setReqItems(copy);
                      }}
                      placeholder="Numéro de Lot / Batch (ex: BATCH-2026-A)"
                      style={styles.input}
                    />
                    <Text style={styles.label}>PROBLÈME (LISTE STANDARD) :</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }}>
                      {metadata.problems.map((pb) => (
                        <TouchableOpacity
                          key={pb.id}
                          onPress={() => {
                            const copy = [...reqItems];
                            copy[idx].problem_id = pb.id;
                            setReqItems(copy);
                          }}
                          style={[styles.filterChip, item.problem_id === pb.id && { backgroundColor: C.blue, borderColor: C.blue }]}
                        >
                          <Text style={[styles.filterText, item.problem_id === pb.id && { color: "#FFF" }]}>{pb.label}</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                    <TextInput
                      value={item.photo_url}
                      onChangeText={(val) => {
                        const copy = [...reqItems];
                        copy[idx].photo_url = val;
                        setReqItems(copy);
                      }}
                      placeholder="Lien Photo / Preuve (Optionnel)"
                      style={[styles.input, { marginBottom: 0 }]}
                    />
                  </View>
                ))}

                <TouchableOpacity
                  onPress={() => setReqItems([...reqItems, { serial_number: "", model: "Feitian F20", batch_number: "BATCH-2026-A", problem_id: 1, photo_url: "" }])}
                  style={{ padding: 10, alignItems: "center", marginBottom: 12 }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "800", color: C.blue }}>+ Ajouter un autre terminal à cette demande</Text>
                </TouchableOpacity>

                <TouchableOpacity style={styles.primaryBtn} onPress={handleCreateRequest}>
                  <Text style={styles.primaryBtnText}>Envoyer la demande ({reqItems.length} TPE)</Text>
                </TouchableOpacity>
              </ScrollView>
            </View>
          </View>
        </Modal>

        {/* MODAL NOTIFICATIONS INTERNES */}
        <Modal visible={notifModal} transparent animationType="slide">
          <View style={styles.modalOverlay}>
            <View style={[styles.modalContent, { maxHeight: "75%" }]}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
                <Text style={{ fontSize: 18, fontWeight: "900", color: C.ink }}>
                  Notifications ({notificationsList.length})
                </Text>
                <TouchableOpacity onPress={() => setNotifModal(false)}>
                  <Ionicons name="close" size={22} color={C.ink} />
                </TouchableOpacity>
              </View>

              <ScrollView showsVerticalScrollIndicator={false}>
                {notificationsList.length === 0 ? (
                  <Text style={styles.emptyText}>Aucune notification en attente.</Text>
                ) : (
                  notificationsList.map((n, idx) => (
                    <TouchableOpacity
                      key={idx}
                      style={[
                        styles.card,
                        n.type === "danger" && { borderColor: C.red, backgroundColor: C.redSoft }
                      ]}
                      onPress={() => {
                        setNotifModal(false);
                        setActiveTab("Repairs");
                        openRepairDetails(n.id);
                      }}
                    >
                      <Text style={{ fontSize: 13, fontWeight: "900", color: n.type === "danger" ? C.red : C.ink }}>
                        {n.title}
                      </Text>
                      <Text style={{ fontSize: 11, color: n.type === "danger" ? C.red : C.muted, marginTop: 4 }}>
                        {n.desc}
                      </Text>
                      <Text style={{ fontSize: 10, fontWeight: "800", color: C.blue, marginTop: 6 }}>
                        Voir le dossier {n.id} →
                      </Text>
                    </TouchableOpacity>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>

        <View style={styles.bottomNav}>
          <TouchableOpacity style={styles.navItem} onPress={() => { setActiveTab("Repairs"); setSelectedRepair(null); }}>
            <Ionicons name="clipboard-outline" size={20} color={activeTab === "Repairs" ? C.blue : C.muted} />
            <Text style={[styles.navLabel, activeTab === "Repairs" && { color: C.blue }]}>Repairs</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.navItem} onPress={() => { setActiveTab("Terminals"); setSelectedRepair(null); }}>
            <Ionicons name="barcode-outline" size={20} color={activeTab === "Terminals" ? C.blue : C.muted} />
            <Text style={[styles.navLabel, activeTab === "Terminals" && { color: C.blue }]}>Terminals</Text>
          </TouchableOpacity>

          {user.role === "Manager" && (
            <TouchableOpacity style={styles.navItem} onPress={() => { setActiveTab("Stats"); setSelectedRepair(null); }}>
              <Ionicons name="bar-chart-outline" size={20} color={activeTab === "Stats" ? C.blue : C.muted} />
              <Text style={[styles.navLabel, activeTab === "Stats" && { color: C.blue }]}>Stats</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  phoneWrapper: { flex: 1, backgroundColor: "#0F172A", justifyContent: "center", alignItems: "center" },
  container: { width: "100%", maxWidth: 430, height: "100%", maxHeight: 900, backgroundColor: C.bg, overflow: "hidden", position: "relative" },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 20, paddingTop: 16, paddingBottom: 12, backgroundColor: C.white, borderBottomWidth: 1, borderBottomColor: C.line },
  logoBox: { width: 38, height: 38, borderRadius: 12, backgroundColor: C.ink, justifyContent: "center", alignItems: "center" },
  appTitle: { fontSize: 17, fontWeight: "900", color: C.ink },
  appSubtitle: { fontSize: 9, fontWeight: "700", color: C.muted, letterSpacing: 0.8 },
  notifBadge: { flexDirection: "row", alignItems: "center", backgroundColor: C.orangeSoft, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  logoutIconBtn: { padding: 8, backgroundColor: C.redSoft, borderRadius: 10 },
  pageTitle: { fontSize: 20, fontWeight: "900", color: C.ink, marginBottom: 14 },
  sectionTitle: { fontSize: 14, fontWeight: "800", color: C.ink, marginBottom: 10 },
  card: { backgroundColor: C.white, borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: C.line },
  label: { fontSize: 10, fontWeight: "800", color: C.muted, marginBottom: 6 },
  input: { backgroundColor: C.white, borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, fontSize: 13, color: C.ink, marginBottom: 12 },
  primaryBtn: { backgroundColor: C.blue, borderRadius: 12, padding: 14, alignItems: "center" },
  primaryBtnText: { color: "#FFF", fontSize: 13, fontWeight: "800" },
  quickRoleBtn: { backgroundColor: C.blueSoft, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  searchBox: { flexDirection: "row", alignItems: "center", backgroundColor: C.white, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 12, borderWidth: 1, borderColor: C.line },
  searchRow: { flexDirection: "row", gap: 8, marginBottom: 12 },
  scanBtn: { backgroundColor: C.ink, width: 46, borderRadius: 12, justifyContent: "center", alignItems: "center" },
  chip: { backgroundColor: C.blueSoft, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  chipText: { fontSize: 11, fontWeight: "700", color: C.blue },
  filterChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: C.white, borderWidth: 1, borderColor: C.line, marginRight: 8 },
  filterText: { fontSize: 11, fontWeight: "700", color: C.muted },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  badgeText: { fontSize: 10, fontWeight: "800" },
  metaText: { fontSize: 11, color: C.muted, marginTop: 4 },
  emptyText: { textAlign: "center", color: C.muted, marginTop: 30, fontSize: 13 },
  backBtn: { width: 38, height: 38, borderRadius: 12, backgroundColor: C.white, justifyContent: "center", alignItems: "center", marginRight: 10, borderWidth: 1, borderColor: C.line },
  alertBanner: { flexDirection: "row", alignItems: "center", backgroundColor: C.redSoft, borderColor: C.red, borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 12 },
  partSelectRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: 10, borderRadius: 10, borderWidth: 1, borderColor: C.line, marginBottom: 6 },
  fabBtn: { position: "absolute", bottom: 80, right: 20, width: 54, height: 54, borderRadius: 16, backgroundColor: C.blue, justifyContent: "center", alignItems: "center", elevation: 5 },
  modalOverlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.45)" },
  modalContent: { backgroundColor: C.white, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20 },
  bottomNav: { position: "absolute", bottom: 0, left: 0, right: 0, flexDirection: "row", justifyContent: "space-around", backgroundColor: C.white, borderTopWidth: 1, borderTopColor: C.line, paddingVertical: 12 },
  navItem: { alignItems: "center" },
  navLabel: { fontSize: 10, fontWeight: "700", marginTop: 2, color: C.muted }
});