import Head from 'next/head';
import Link from 'next/link';
import { MdLocalHospital } from 'react-icons/md';
import { FiArrowLeft } from 'react-icons/fi';

// Shared frame for sign-in, registration, reset and invite pages.
export default function AuthShell({ title, heading, subtitle, children, aside, wide = false }) {
  return (
    <>
      <Head>
        <title>{`${title} – MediVault`}</title>
      </Head>
      <div className="min-h-screen bg-gradient-to-br from-teal-900 via-emerald-800 to-cyan-900 flex items-center justify-center p-4">
        <div className="absolute top-4 left-4 z-10">
          <Link
            href="/"
            className="flex items-center gap-2 px-4 py-2 bg-white bg-opacity-10 hover:bg-opacity-20 border border-white border-opacity-30 text-white text-sm font-medium rounded-xl"
          >
            <FiArrowLeft className="h-4 w-4" />
            Home
          </Link>
        </div>
        {aside && <div className="absolute top-4 right-4 z-10">{aside}</div>}
        <div className={`relative bg-white rounded-2xl shadow-2xl w-full ${wide ? 'max-w-2xl' : 'max-w-md'} p-8`}>
          <div className="text-center mb-6">
            <div className="flex justify-center mb-3">
              <div className="p-3 bg-gradient-to-r from-emerald-100 to-teal-100 rounded-2xl">
                <MdLocalHospital className="h-10 w-10 text-emerald-600" />
              </div>
            </div>
            <h1 className="text-2xl font-bold text-emerald-700">{heading}</h1>
            {subtitle && <p className="text-gray-500 text-sm mt-1">{subtitle}</p>}
          </div>
          {children}
        </div>
      </div>
    </>
  );
}
