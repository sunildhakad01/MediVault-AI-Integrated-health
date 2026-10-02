import ComingSoonFeature from "../../components/common/ComingSoonFeature";

export default function DoctorImagingPage() {
  return (
    <ComingSoonFeature
      icon="🩻"
      title="X-ray / MRI Machine Integration"
      description="Direct DICOM integration with imaging equipment — scans will flow straight from the machine into the patient's record vault (IPFS + blockchain anchoring), with AI-Vaidya assisting in analysis."
      buttonLabel="Connect imaging device"
    />
  );
}
