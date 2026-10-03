import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import apiClient, { errorCode, errorMessage, fetchAllPages, idempotencyKey } from "../../utils/api";
import { formatPaise, rupeesToPaise } from "../../utils/money";
import toast from "react-hot-toast";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { MdLocalPharmacy } from "react-icons/md";

const EMPTY_ITEM = { name: "", category: "medicine", controlled: false, batchNumber: "", expiryDate: "", openingQuantity: "", reorderLevel: "10", unitPrice: "" };
const KINDS = [
  { value: "receive", label: "Receive stock" },
  { value: "dispense", label: "Dispense" },
  { value: "return", label: "Return to stock" },
  { value: "expire", label: "Expired / damaged" },
  { value: "adjust", label: "Count correction" },
];

/** Stock movement form for one item (every change is a ledger entry). */
function MovementForm({ item, onDone, onCancel }) {
  const [m, setM] = useState({ kind: "receive", quantity: "", direction: "in", reason: "", patientId: "", prescriptionId: "", witnessUserId: "" });
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(idempotencyKey);
  const set = (k, v) => setM((p) => ({ ...p, [k]: v }));
  const controlledDispense = item.controlled && m.kind === "dispense";
  const input = "border border-gray-200 rounded-lg px-2 py-1.5 text-sm";

  const submit = async (e) => {
    e.preventDefault();
    const quantity = Number(m.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) return toast.error("Enter a whole quantity of at least 1");
    const clean = (v) => (v.trim() ? v.trim() : undefined);
    setSaving(true);
    try {
      const { data } = await apiClient.post(
        `/v1/pharmacy/items/${item.id}/movements`,
        {
          kind: m.kind,
          quantity,
          ...(m.kind === "adjust" && { direction: m.direction }),
          reason: clean(m.reason),
          patientId: clean(m.patientId),
          prescriptionId: clean(m.prescriptionId),
          witnessUserId: clean(m.witnessUserId),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(`Recorded. New balance: ${data.data.item.quantity}`);
      onDone(data.data.item);
    } catch (err) {
      toast.error(errorCode(err) === "INSUFFICIENT_STOCK" ? errorMessage(err) : errorMessage(err) || "Nothing was recorded");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="bg-gray-50 rounded-xl p-3 mt-2 flex flex-wrap gap-2 items-end">
      <select aria-label="Movement" className={input} value={m.kind} onChange={(e) => set("kind", e.target.value)}>
        {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </select>
      {m.kind === "adjust" && (
        <select aria-label="Direction" className={input} value={m.direction} onChange={(e) => set("direction", e.target.value)}>
          <option value="in">Add</option>
          <option value="out">Remove</option>
        </select>
      )}
      <input aria-label="Quantity" className={`${input} w-24`} type="number" min="1" placeholder="Qty" value={m.quantity} onChange={(e) => set("quantity", e.target.value)} />
      <input aria-label="Reason" className={`${input} flex-1 min-w-40`} placeholder={m.kind === "receive" || m.kind === "dispense" ? "Note (optional)" : "Reason (required)"} value={m.reason} onChange={(e) => set("reason", e.target.value)} />
      {m.kind === "dispense" && (
        <>
          <input aria-label="Patient MediVault ID" className={input} placeholder={controlledDispense ? "Patient MV ID *" : "Patient MV ID"} value={m.patientId} onChange={(e) => set("patientId", e.target.value)} />
          <input aria-label="Prescription ID" className={input} placeholder={controlledDispense ? "Prescription ID *" : "Prescription ID"} value={m.prescriptionId} onChange={(e) => set("prescriptionId", e.target.value)} />
        </>
      )}
      {controlledDispense && (
        <input aria-label="Witness user ID" className={input} placeholder="Witness staff ID *" value={m.witnessUserId} onChange={(e) => set("witnessUserId", e.target.value)} />
      )}
      <button type="submit" disabled={saving} className="px-3 py-1.5 bg-teal-600 text-white rounded-lg text-sm disabled:opacity-50">
        {saving ? "Saving…" : "Record"}
      </button>
      <button type="button" onClick={onCancel} className="px-3 py-1.5 text-gray-500 text-sm">Cancel</button>
    </form>
  );
}

export default function HospitalPharmacyPage() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(EMPTY_ITEM);
  const [saving, setSaving] = useState(false);
  const [addKey, setAddKey] = useState(idempotencyKey);
  const [movingId, setMovingId] = useState(null);
  const [removing, setRemoving] = useState(null); // { id, reason }

  const load = useCallback(async () => {
    try {
      setItems(await fetchAllPages("/v1/pharmacy/items"));
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load inventory");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const addItem = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return toast.error("Item name is required");
    const unitPricePaise = form.unitPrice ? rupeesToPaise(form.unitPrice) : 0;
    if (unitPricePaise === null) return toast.error("Enter a valid price (up to 2 decimals)");
    setSaving(true);
    try {
      await apiClient.post(
        "/v1/pharmacy/items",
        {
          name: form.name.trim(),
          category: form.category,
          controlled: form.controlled,
          batchNumber: form.batchNumber.trim() || undefined,
          expiryDate: form.expiryDate || undefined,
          openingQuantity: Number(form.openingQuantity || 0),
          reorderLevel: Number(form.reorderLevel || 0),
          unitPricePaise,
        },
        { headers: { "Idempotency-Key": addKey } },
      );
      toast.success("Item added");
      setForm(EMPTY_ITEM);
      setAddKey(idempotencyKey());
      setShowForm(false);
      await load();
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to add item");
    } finally {
      setSaving(false);
    }
  };

  const removeItem = async () => {
    try {
      await apiClient.post(`/v1/pharmacy/items/${removing.id}/remove`, { reason: removing.reason.trim() });
      setItems((list) => list.filter((i) => i.id !== removing.id));
      setRemoving(null);
      toast.success("Item removed (its history is kept)");
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to remove item");
    }
  };

  const input = "w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:ring-1 focus:ring-teal-500";
  const lowCount = items.filter((i) => i.lowStock).length;

  return (
    <>
      <Head><title>Pharmacy — MediVault</title></Head>
      <div className="max-w-5xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <MdLocalPharmacy className="text-3xl text-teal-600" />
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Pharmacy Inventory</h1>
              <p className="text-sm text-gray-500">
                {items.length} items{lowCount > 0 && <span className="text-red-500 font-medium"> · {lowCount} low stock</span>}
              </p>
            </div>
          </div>
          <button onClick={() => setShowForm((s) => !s)} className="flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium">
            <FiPlus /> Add item
          </button>
        </div>

        {showForm && (
          <form onSubmit={addItem} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-6 grid sm:grid-cols-3 gap-3">
            <input aria-label="Item name" className={`${input} sm:col-span-2`} placeholder="Item name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <select aria-label="Category" className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="medicine">Medicine</option>
              <option value="consumable">Consumable</option>
              <option value="equipment">Equipment</option>
            </select>
            <input aria-label="Batch number" className={input} placeholder="Batch no." value={form.batchNumber} onChange={(e) => setForm({ ...form, batchNumber: e.target.value })} />
            <input aria-label="Expiry date" className={input} type="date" value={form.expiryDate} onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
            <input aria-label="Opening quantity" className={input} type="number" min="0" placeholder="Opening quantity" value={form.openingQuantity} onChange={(e) => setForm({ ...form, openingQuantity: e.target.value })} />
            <input aria-label="Reorder level" className={input} type="number" min="0" placeholder="Reorder level" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} />
            <input aria-label="Unit price" className={input} type="text" inputMode="decimal" placeholder="Unit price (₹)" value={form.unitPrice} onChange={(e) => setForm({ ...form, unitPrice: e.target.value })} />
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={form.controlled} onChange={(e) => setForm({ ...form, controlled: e.target.checked })} />
              Controlled substance (witnessed dispensing)
            </label>
            <button type="submit" disabled={saving} className="px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? "Adding…" : "Add"}
            </button>
          </form>
        )}

        {loading ? (
          <p className="text-gray-400 py-10 text-center">Loading inventory…</p>
        ) : items.length === 0 ? (
          <p className="text-gray-400 py-10 text-center">No items yet — add your first stock item.</p>
        ) : (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-400 uppercase border-b border-gray-100">
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Batch / Expiry</th>
                  <th className="px-4 py-3">Stock</th>
                  <th className="px-4 py-3">Price</th>
                  <th className="px-4 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {items.map((i) => (
                  <tr key={i.id} className={i.lowStock ? "bg-red-50/40" : ""}>
                    <td className="px-4 py-3 align-top">
                      <p className="font-medium text-gray-900">{i.name}</p>
                      <p className="text-xs text-gray-400 capitalize">
                        {i.category}{i.controlled && <span className="ml-1 text-purple-600 font-medium">· controlled</span>}
                      </p>
                      {movingId === i.id && (
                        <MovementForm
                          item={i}
                          onCancel={() => setMovingId(null)}
                          onDone={(updated) => { setItems((list) => list.map((x) => (x.id === updated.id ? updated : x))); setMovingId(null); }}
                        />
                      )}
                      {removing?.id === i.id && (
                        <div className="mt-2 flex flex-wrap gap-2 items-center bg-red-50 rounded-lg p-2">
                          <input aria-label="Removal reason" className="border border-red-200 rounded-lg px-2 py-1 text-sm flex-1" placeholder="Reason for removing (required)"
                            value={removing.reason} onChange={(e) => setRemoving({ ...removing, reason: e.target.value })} />
                          <button onClick={removeItem} disabled={removing.reason.trim().length < 3} className="px-3 py-1 text-sm text-white bg-red-600 rounded-lg disabled:opacity-50">Remove</button>
                          <button onClick={() => setRemoving(null)} className="px-3 py-1 text-sm text-gray-600">Cancel</button>
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 align-top">
                      {i.batchNumber || "—"}
                      {i.expiryDate && <span className={i.expiringSoon ? "text-amber-600 font-medium" : ""}>{" · exp "}{i.expiryDate}</span>}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span className={`font-semibold ${i.lowStock ? "text-red-600" : "text-gray-800"}`}>{i.quantity}</span>
                      {i.lowStock && <span className="ml-1 text-xs text-red-500 font-medium">low</span>}
                      <button onClick={() => setMovingId(i.id)} className="ml-2 text-xs text-teal-700 underline">Stock movement</button>
                    </td>
                    <td className="px-4 py-3 text-gray-600 align-top">{formatPaise(i.unitPricePaise)}</td>
                    <td className="px-4 py-3 text-right align-top">
                      <button onClick={() => setRemoving({ id: i.id, reason: "" })} className="text-gray-300 hover:text-red-500" title="Remove item"><FiTrash2 /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
