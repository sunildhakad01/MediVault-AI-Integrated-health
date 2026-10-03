import { useState, useEffect, useCallback } from "react";
import Head from "next/head";
import apiClient, { errorMessage } from "../../utils/api";
import toast from "react-hot-toast";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { MdLocalPharmacy } from "react-icons/md";
import { useAuth } from "../../context/AuthContext";

export default function HospitalPharmacyPage() {
  const [hospitalId, setHospitalId] = useState(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ name: "", category: "medicine", batchNumber: "", expiryDate: "", quantity: "", reorderLevel: "10", unitPrice: "" });
  const [saving, setSaving] = useState(false);

  const { user } = useAuth();
  useEffect(() => { setHospitalId(user?.hospitalId ?? null); }, [user?.hospitalId]);

  const load = useCallback(async (hid) => {
    if (!hid) { setLoading(false); return; }
    try {
      const { data } = await apiClient.get(`/pharmacy/${hid}`);
      setItems(data.data || []);
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to load inventory");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (hospitalId) load(hospitalId); }, [hospitalId, load]);

  const addItem = async (e) => {
    e.preventDefault();
    if (!form.name) return toast.error("Item name is required");
    setSaving(true);
    try {
      await apiClient.post(`/pharmacy/${hospitalId}`, form);
      toast.success("Item added");
      setForm({ name: "", category: "medicine", batchNumber: "", expiryDate: "", quantity: "", reorderLevel: "10", unitPrice: "" });
      setShowForm(false);
      await load(hospitalId);
    } catch (err) {
      toast.error(errorMessage(err) || "Failed to add item");
    } finally {
      setSaving(false);
    }
  };

  const adjustQty = async (item, delta) => {
    const quantity = Math.max(0, item.quantity + delta);
    try {
      await apiClient.put(`/pharmacy/${hospitalId}/${item.id}`, { quantity });
      setItems((list) => list.map((i) => (i.id === item.id ? { ...i, quantity, lowStock: quantity <= i.reorderLevel } : i)));
    } catch (err) {
      toast.error("Failed to update stock");
    }
  };

  const removeItem = async (item) => {
    if (!window.confirm(`Remove "${item.name}" from inventory?`)) return;
    try {
      await apiClient.delete(`/pharmacy/${hospitalId}/${item.id}`);
      setItems((list) => list.filter((i) => i.id !== item.id));
      toast.success("Item removed");
    } catch (err) {
      toast.error("Failed to remove item");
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
          <button onClick={() => setShowForm((s) => !s)}
            className="flex items-center gap-2 px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium">
            <FiPlus /> Add item
          </button>
        </div>

        {showForm && (
          <form onSubmit={addItem} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-6 grid sm:grid-cols-3 gap-3">
            <input className={`${input} sm:col-span-2`} placeholder="Item name *" value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <select className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="medicine">Medicine</option>
              <option value="consumable">Consumable</option>
              <option value="equipment">Equipment</option>
            </select>
            <input className={input} placeholder="Batch no." value={form.batchNumber}
              onChange={(e) => setForm({ ...form, batchNumber: e.target.value })} />
            <input className={input} type="date" value={form.expiryDate}
              onChange={(e) => setForm({ ...form, expiryDate: e.target.value })} />
            <input className={input} type="number" min="0" placeholder="Quantity" value={form.quantity}
              onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
            <input className={input} type="number" min="0" placeholder="Reorder level" value={form.reorderLevel}
              onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} />
            <input className={input} type="number" min="0" step="0.01" placeholder="Unit price (₹)" value={form.unitPrice}
              onChange={(e) => setForm({ ...form, unitPrice: e.target.value })} />
            <button type="submit" disabled={saving}
              className="px-4 py-2 bg-teal-600 text-white rounded-xl text-sm font-medium disabled:opacity-50">
              {saving ? "Adding…" : "Add"}
            </button>
          </form>
        )}

        {loading ? (
          <p className="text-gray-400 py-10 text-center">Loading inventory…</p>
        ) : !hospitalId ? (
          <p className="text-gray-400 py-10 text-center">Sign in as a hospital admin to manage the pharmacy.</p>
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
                    <td className="px-4 py-3">
                      <p className="font-medium text-gray-900">{i.name}</p>
                      <p className="text-xs text-gray-400 capitalize">{i.category}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500">
                      {i.batchNumber || "—"}
                      {i.expiryDate && (
                        <span className={i.expiringSoon ? "text-amber-600 font-medium" : ""}>
                          {" · exp "}{new Date(i.expiryDate).toLocaleDateString("en-IN")}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button onClick={() => adjustQty(i, -1)} className="w-6 h-6 rounded-lg bg-gray-100 text-gray-600">−</button>
                        <span className={`font-semibold ${i.lowStock ? "text-red-600" : "text-gray-800"}`}>{i.quantity}</span>
                        <button onClick={() => adjustQty(i, +1)} className="w-6 h-6 rounded-lg bg-gray-100 text-gray-600">+</button>
                        {i.lowStock && <span className="text-xs text-red-500 font-medium">low</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-gray-600">₹{i.unitPrice}</td>
                    <td className="px-4 py-3 text-right">
                      <button onClick={() => removeItem(i)} className="text-gray-300 hover:text-red-500"><FiTrash2 /></button>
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
