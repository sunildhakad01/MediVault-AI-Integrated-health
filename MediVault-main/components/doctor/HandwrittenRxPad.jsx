import { useRef, useState, useEffect } from "react";

/**
 * Full-page handwriting canvas for e-pen / stylus / touch prescription writing.
 * Captures as a PNG data URL via onSaved(dataUrl).
 */
export default function HandwrittenRxPad({ initialImage, onSaved, onClose }) {
  const canvasRef = useRef(null);
  const drawing = useRef(false);
  const last = useRef({ x: 0, y: 0 });
  const [isEmpty, setIsEmpty] = useState(!initialImage);
  const [penSize, setPenSize] = useState(2);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Ruled lines like a prescription pad
    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    for (let y = 60; y < canvas.height; y += 40) {
      ctx.beginPath();
      ctx.moveTo(20, y);
      ctx.lineTo(canvas.width - 20, y);
      ctx.stroke();
    }
    if (initialImage) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      img.src = initialImage;
    }
  }, [initialImage]);

  const getPos = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const point = e.touches ? e.touches[0] : e;
    return {
      x: (point.clientX - rect.left) * scaleX,
      y: (point.clientY - rect.top) * scaleY,
    };
  };

  const start = (e) => {
    e.preventDefault();
    drawing.current = true;
    last.current = getPos(e);
  };

  const move = (e) => {
    if (!drawing.current) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const pos = getPos(e);
    ctx.strokeStyle = "#1f2937";
    ctx.lineWidth = penSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(last.current.x, last.current.y);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    last.current = pos;
    setIsEmpty(false);
  };

  const end = () => { drawing.current = false; };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#e5e7eb";
    ctx.lineWidth = 1;
    for (let y = 60; y < canvas.height; y += 40) {
      ctx.beginPath();
      ctx.moveTo(20, y);
      ctx.lineTo(canvas.width - 20, y);
      ctx.stroke();
    }
    setIsEmpty(true);
  };

  const save = () => {
    if (isEmpty) return;
    onSaved(canvasRef.current.toDataURL("image/png"));
  };

  return (
    <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl mx-auto p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-bold text-gray-900">✍️ Write prescription with e-pen</h3>
        <div className="flex items-center gap-2 text-xs text-gray-500">
          Pen:
          {[2, 3, 5].map((s) => (
            <button
              key={s}
              onClick={() => setPenSize(s)}
              className={`w-7 h-7 rounded-full border flex items-center justify-center ${
                penSize === s ? "border-teal-500 bg-teal-50" : "border-gray-200"
              }`}
            >
              <span className="rounded-full bg-gray-800" style={{ width: s + 2, height: s + 2 }} />
            </button>
          ))}
        </div>
      </div>

      <canvas
        ref={canvasRef}
        width={1100}
        height={800}
        className="w-full border-2 border-dashed border-gray-300 rounded-xl touch-none cursor-crosshair bg-white"
        style={{ touchAction: "none" }}
        onMouseDown={start}
        onMouseMove={move}
        onMouseUp={end}
        onMouseLeave={end}
        onTouchStart={start}
        onTouchMove={move}
        onTouchEnd={end}
      />

      <div className="flex gap-2 mt-3">
        <button
          onClick={save}
          disabled={isEmpty}
          className="flex-1 px-4 py-2.5 bg-teal-600 text-white rounded-xl font-medium disabled:opacity-40"
        >
          Use this prescription
        </button>
        <button onClick={clear} className="px-4 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-600">
          Clear
        </button>
        <button onClick={onClose} className="px-4 py-2.5 border border-gray-200 rounded-xl text-sm text-gray-600">
          Cancel
        </button>
      </div>
      <p className="mt-2 text-xs text-gray-400">
        Works with Apple Pencil / stylus on tablets, or mouse on desktop. Saving the image needs
        the encrypted file store, which is not enabled yet; type the prescription meanwhile.
      </p>
    </div>
  );
}
