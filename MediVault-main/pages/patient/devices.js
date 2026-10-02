import ComingSoonFeature from "../../components/common/ComingSoonFeature";

export default function PatientDevicesPage() {
  return (
    <ComingSoonFeature
      icon="⌚"
      title="IoT Health Devices"
      description="Connect smartwatches, glucometers, BP monitors and other health devices to sync your vitals into MediVault automatically. Your device data will be consent-gated and encrypted, just like your medical records."
      buttonLabel="Connect device"
    />
  );
}
