import { useLocation } from 'react-router-dom';

export default function PageNotFound() {
  const location = useLocation();
  const pageName = location.pathname.substring(1) || '/';

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50">
      <div className="max-w-md w-full text-center space-y-6">
        <h1 className="text-7xl font-light text-slate-300">404</h1>
        <div className="h-0.5 w-16 bg-slate-200 mx-auto" />
        <h2 className="text-2xl font-medium text-slate-800">Página no encontrada</h2>
        <p className="text-slate-600 leading-relaxed">
          La ruta <span className="font-medium text-slate-700">"{pageName}"</span> no existe en esta app.
        </p>
        <button
          type="button"
          onClick={() => { window.location.href = '/'; }}
          className="inline-flex items-center px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          Ir al inicio
        </button>
      </div>
    </div>
  );
}
