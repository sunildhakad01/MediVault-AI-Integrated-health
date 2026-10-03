import { useState, useEffect } from "react";
import apiClient, { errorMessage, fetchAllPages } from "../../utils/api";
import toast from "react-hot-toast";
import {
  FiFileText,
  FiChevronDown,
  FiChevronUp,
  FiCreditCard,
  FiX,
  FiCheckCircle,
} from "react-icons/fi";
import {
  MdPayment,
  MdReceiptLong,
} from "react-icons/md";
import { Card, Button } from "../common";
import LoadingSpinner from "../common/LoadingSpinner";

// ─── Formatting helpers ───────────────────────────────────────────────────────

const formatINR = (amount) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
  }).format(amount);

const formatDate = (dateStr) => {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
};

const formatDateTimeIST = (dateStr) => {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  let hours = d.getHours();
  const mins = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return `${dd}/${mm}/${yyyy} ${hours}:${mins} ${ampm} IST`;
};

// ─── Status badge ─────────────────────────────────────────────────────────────

const StatusBadge = ({ status }) => {
  const map = {
    paid: "bg-emerald-100 text-emerald-800 border border-emerald-300",
    pending: "bg-amber-100 text-amber-800 border border-amber-300",
    failed: "bg-red-100 text-red-800 border border-red-300",
    refunded: "bg-gray-100 text-gray-700 border border-gray-300",
  };
  const label = status
    ? status.charAt(0).toUpperCase() + status.slice(1)
    : "Unknown";
  return (
    <span
      className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
        map[status] || "bg-gray-100 text-gray-600 border border-gray-200"
      }`}
    >
      {label}
    </span>
  );
};

// ─── Load Razorpay script helper ──────────────────────────────────────────────

const loadRazorpayScript = () =>
  new Promise((resolve) => {
    if (window.Razorpay) return resolve(true);
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });

// ─── Payment modal ────────────────────────────────────────────────────────────
// The server decides the mode. "mock" (development only) is shown as a TEST
// PAYMENT: no money moves, and the server signs the test confirmation itself.

/** v1 invoice (paise) -> the shape this screen shows (rupees, display only). */
const toPatientView = (inv) => ({
  _id: inv.id,
  invoiceId: inv.invoiceNumber,
  hospitalName: inv.hospitalName,
  createdAt: inv.createdAt,
  status: inv.status === 'sent' ? 'pending' : inv.status,
  subtotal: inv.subtotalPaise / 100,
  gst: inv.gstAmountPaise / 100,
  gstRate: inv.gstRateBp / 100,
  total: inv.totalPaise / 100,
  gstin: inv.gstin,
  paymentMethod: inv.paymentMethod,
  paymentReference: inv.paymentReference,
  paidAt: inv.paidAt,
  lineItems: inv.lineItems.map((li) => ({ description: li.service, qty: li.qty, amount: li.amountPaise / 100 })),
});

const PaymentModal = ({ invoice, onClose, onSuccess }) => {
  // Stages: 'start' | 'test' | 'processing' | 'success'
  const [stage, setStage] = useState("start");
  const [order, setOrder] = useState(null);
  const [paid, setPaid] = useState(null);

  const verify = async (o, paymentId, signature) => {
    const { data } = await apiClient.post("/v1/payments/verify", {
      invoiceId: invoice._id,
      orderId: o.orderId,
      paymentId,
      signature,
    });
    const result = data.data;
    setPaid({ ...toPatientView(result.invoice), paymentId: result.paymentId, test: result.test });
    setStage("success");
    toast.success(result.test ? "Test payment recorded (no money moved)." : "Payment confirmed.");
    onSuccess(toPatientView(result.invoice));
  };

  const start = async () => {
    setStage("processing");
    try {
      const { data } = await apiClient.post("/v1/payments/orders", { invoiceId: invoice._id });
      const o = data.data;
      setOrder(o);
      if (o.mode === "mock") {
        setStage("test");
        return;
      }
      const loaded = await loadRazorpayScript();
      if (!loaded) {
        toast.error("Could not load the payment window. Check your connection and try again.");
        setStage("start");
        return;
      }
      const rzp = new window.Razorpay({
        key: o.keyId,
        amount: o.amountPaise,
        currency: o.currency,
        name: "MediVault",
        description: `Invoice ${invoice.invoiceId}`,
        order_id: o.orderId,
        handler: async (response) => {
          setStage("processing");
          try {
            await verify(o, response.razorpay_payment_id, response.razorpay_signature);
          } catch (err) {
            toast.error(errorMessage(err) || "The payment could not be verified. If money was taken, it will be matched automatically.");
            setStage("start");
          }
        },
        theme: { color: "#0d9488" },
        modal: { ondismiss: () => setStage("start") },
      });
      rzp.open();
    } catch (err) {
      toast.error(errorMessage(err) || "Online payment could not be started.");
      setStage("start");
    }
  };

  const completeTest = async () => {
    setStage("processing");
    try {
      await verify(order, order.test.paymentId, order.test.signature);
    } catch (err) {
      toast.error(errorMessage(err) || "The test payment failed.");
      setStage("test");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
        <div className="bg-gradient-to-r from-teal-500 to-cyan-500 p-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <MdPayment className="h-6 w-6 text-white" />
            <h2 className="text-lg font-bold text-white">Pay Invoice {invoice.invoiceId}</h2>
          </div>
          {stage !== "processing" && (
            <button onClick={onClose} className="text-white hover:text-teal-100 transition-colors" title="Close">
              <FiX className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="p-6">
          {stage === "processing" && (
            <div className="text-center py-8 space-y-4">
              <LoadingSpinner size="large" />
              <p className="text-gray-600 font-medium">Waiting for the server…</p>
              <p className="text-gray-400 text-sm">Please do not close this window.</p>
            </div>
          )}

          {stage === "start" && (
            <div className="space-y-5">
              <div>
                <p className="text-gray-600 mb-1 text-sm">Amount to pay:</p>
                <p className="text-3xl font-bold text-gray-900">{formatINR(invoice.total)}</p>
              </div>
              <Button
                onClick={start}
                className="w-full bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-600 hover:to-cyan-600"
              >
                <FiCreditCard className="h-4 w-4 mr-2" /> Pay online (UPI, card, net banking)
              </Button>
              <p className="text-xs text-gray-500">You can also pay at the hospital billing counter.</p>
            </div>
          )}

          {stage === "test" && order && (
            <div className="space-y-4">
              <div role="alert" className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-amber-900">
                <p className="font-bold">TEST PAYMENT</p>
                <p className="text-sm mt-1">
                  This system runs in payment test mode. Completing this records a test payment; no money is charged or moved.
                </p>
              </div>
              <p className="text-sm text-gray-600">
                Amount: <strong>{formatINR(order.amountPaise / 100)}</strong>
              </p>
              <Button onClick={completeTest} className="w-full bg-amber-600 hover:bg-amber-700">
                Complete test payment
              </Button>
            </div>
          )}

          {stage === "success" && paid && (
            <div className="text-center space-y-4">
              <div className="flex justify-center">
                <div className="p-4 bg-emerald-100 rounded-full">
                  <FiCheckCircle className="h-12 w-12 text-emerald-600" />
                </div>
              </div>
              <h3 className="text-xl font-bold text-gray-900">{paid.test ? "Test payment recorded" : "Payment confirmed"}</h3>
              {paid.test && <p className="text-sm font-semibold text-amber-700">TEST PAYMENT — no money moved</p>}
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-left space-y-2 text-sm">
                <div className="flex justify-between"><span className="text-gray-600">Invoice</span><span className="font-semibold">{paid.invoiceId}</span></div>
                <div className="flex justify-between"><span className="text-gray-600">Payment ID</span><span className="font-semibold text-xs break-all">{paid.paymentId}</span></div>
                <div className="flex justify-between"><span className="text-gray-600">Amount</span><span className="font-bold text-emerald-700">{formatINR(paid.total)}</span></div>
                {paid.paidAt && (
                  <div className="flex justify-between"><span className="text-gray-600">Paid at (IST)</span><span className="font-semibold">{formatDateTimeIST(paid.paidAt)}</span></div>
                )}
              </div>
              <Button onClick={onClose} className="w-full bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-600 hover:to-cyan-600">
                Done
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// ─── Invoice card ─────────────────────────────────────────────────────────────

const InvoiceCard = ({ invoice, onPaymentSuccess }) => {
  const [expanded, setExpanded] = useState(false);
  const [showPayModal, setShowPayModal] = useState(false);
  const [localInvoice, setLocalInvoice] = useState(invoice);

  const handlePaySuccess = (updated) => {
    setLocalInvoice((prev) => ({
      ...prev,
      ...updated,
      status: "paid",
    }));
    setShowPayModal(false);
    if (onPaymentSuccess) onPaymentSuccess(updated);
  };

  const inv = localInvoice;

  return (
    <>
      {showPayModal && (
        <PaymentModal
          invoice={inv}
          onClose={() => setShowPayModal(false)}
          onSuccess={handlePaySuccess}
        />
      )}

      <div className="bg-white rounded-2xl border-2 border-teal-100 shadow-sm hover:shadow-md transition-all duration-200">
        {/* Card header */}
        <div className="p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="p-3 bg-gradient-to-r from-teal-500 to-cyan-500 rounded-xl shadow-md">
                <MdReceiptLong className="h-6 w-6 text-white" />
              </div>
              <div>
                <p className="font-bold text-gray-900 text-lg">
                  {inv.invoiceId || `INV-${inv._id?.slice(-8).toUpperCase()}`}
                </p>
                <p className="text-sm text-gray-500">
                  {formatDate(inv.date || inv.createdAt)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <p className="text-xl font-bold text-gray-900">
                {formatINR(inv.total)}
              </p>
              <StatusBadge status={inv.status} />
              {inv.status === "pending" && (
                <Button
                  onClick={() => setShowPayModal(true)}
                  className="bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-600 hover:to-cyan-600 text-sm px-4 py-2"
                >
                  Pay Now
                </Button>
              )}
              <button
                onClick={() => setExpanded((v) => !v)}
                className="flex items-center gap-1 text-sm text-teal-600 hover:text-teal-800 font-medium transition-colors"
              >
                {expanded ? (
                  <>
                    Hide <FiChevronUp className="h-4 w-4" />
                  </>
                ) : (
                  <>
                    View Details <FiChevronDown className="h-4 w-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Expanded detail */}
        {expanded && (
          <div className="border-t border-teal-100 p-5 bg-gray-50 rounded-b-2xl space-y-5">
            {/* Line items table */}
            {inv.lineItems && inv.lineItems.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-gray-700 mb-3">
                  Line Items
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-teal-50 text-teal-800">
                        <th className="text-left px-4 py-2 rounded-l-lg font-semibold">
                          Description
                        </th>
                        <th className="text-right px-4 py-2 rounded-r-lg font-semibold">
                          Amount (₹)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {inv.lineItems.map((item, i) => (
                        <tr
                          key={i}
                          className="border-b border-gray-100 last:border-0"
                        >
                          <td className="px-4 py-2 text-gray-700">
                            {item.description}
                          </td>
                          <td className="px-4 py-2 text-right text-gray-900">
                            {formatINR(item.amount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Totals */}
            <div className="bg-white border border-teal-100 rounded-xl p-4 space-y-2 text-sm">
              {inv.subtotal !== undefined && (
                <div className="flex justify-between text-gray-700">
                  <span>Subtotal</span>
                  <span>{formatINR(inv.subtotal)}</span>
                </div>
              )}
              {inv.gst !== undefined && (
                <div className="flex justify-between text-gray-700">
                  <span>
                    GST ({inv.gstRate !== undefined ? `${inv.gstRate}%` : ""})
                  </span>
                  <span>{formatINR(inv.gst)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-gray-900 border-t border-gray-200 pt-2 mt-1">
                <span>Total</span>
                <span>{formatINR(inv.total)}</span>
              </div>
            </div>

            {/* Meta */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              {inv.gstin && (
                <div className="bg-white border border-gray-200 rounded-xl p-3">
                  <p className="text-gray-500 text-xs mb-1">GSTIN</p>
                  <p className="font-semibold text-gray-900">{inv.gstin}</p>
                </div>
              )}
              {inv.status === "paid" && inv.paymentMethod && (
                <div className="bg-white border border-gray-200 rounded-xl p-3">
                  <p className="text-gray-500 text-xs mb-1">Payment Method</p>
                  <p className="font-semibold text-gray-900 capitalize">
                    {inv.paymentMethod}
                  </p>
                </div>
              )}
              {inv.status === "paid" && inv.paymentReference && (
                <div className="bg-white border border-gray-200 rounded-xl p-3">
                  <p className="text-gray-500 text-xs mb-1">
                    Payment Reference
                  </p>
                  <p className="font-semibold text-gray-900">
                    {inv.paymentReference}
                  </p>
                </div>
              )}
              {inv.status === "paid" && inv.paidAt && (
                <div className="bg-white border border-gray-200 rounded-xl p-3">
                  <p className="text-gray-500 text-xs mb-1">Paid At</p>
                  <p className="font-semibold text-gray-900">
                    {formatDateTimeIST(inv.paidAt)}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
};

// ─── Main component ───────────────────────────────────────────────────────────

const PatientInvoices = () => {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchInvoices = async () => {
      try {
        setLoading(true);
        setInvoices((await fetchAllPages("/v1/invoices/mine")).map(toPatientView));
      } catch (err) {
        toast.error(errorMessage(err) || "Failed to load invoices.");
      } finally {
        setLoading(false);
      }
    };
    fetchInvoices();
  }, []);

  const handlePaymentSuccess = (updated) => {
    setInvoices((prev) =>
      prev.map((inv) =>
        inv._id === updated._id ? { ...inv, ...updated, status: "paid" } : inv
      )
    );
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-64">
        <div className="text-center">
          <LoadingSpinner size="large" />
          <p className="mt-4 text-gray-500 font-medium">Loading invoices…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-teal-600 to-cyan-600 rounded-2xl p-6 text-white shadow-xl">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-white bg-opacity-20 rounded-xl">
            <FiFileText className="h-8 w-8" />
          </div>
          <div>
            <h1 className="text-2xl font-bold">My Invoices</h1>
            <p className="text-teal-100 text-sm mt-1">
              View and manage all your medical invoices
            </p>
          </div>
        </div>

        {/* Summary chips */}
        <div className="flex flex-wrap gap-3 mt-5">
          {["paid", "pending", "failed", "refunded"].map((s) => {
            const count = invoices.filter((inv) => inv.status === s).length;
            if (count === 0) return null;
            return (
              <span
                key={s}
                className="bg-white bg-opacity-20 text-white text-xs font-semibold px-3 py-1 rounded-full capitalize"
              >
                {count} {s}
              </span>
            );
          })}
        </div>
      </div>

      {/* Invoice list */}
      {invoices.length === 0 ? (
        <Card className="bg-gradient-to-br from-teal-50 to-cyan-50 border-2 border-teal-200">
          <div className="text-center py-16">
            <div className="p-5 bg-teal-100 rounded-full w-fit mx-auto mb-5">
              <FiFileText className="h-10 w-10 text-teal-600" />
            </div>
            <h3 className="text-lg font-bold text-gray-900 mb-2">
              No invoices yet
            </h3>
            <p className="text-gray-500 text-sm">
              Your billing history will appear here after consultations or
              purchases.
            </p>
          </div>
        </Card>
      ) : (
        <div className="space-y-4">
          {invoices.map((inv) => (
            <InvoiceCard
              key={inv._id || inv.invoiceId}
              invoice={inv}
              onPaymentSuccess={handlePaymentSuccess}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export default PatientInvoices;
