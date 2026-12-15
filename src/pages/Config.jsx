import React, { useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Download, Upload, Trash2, Store, Database } from 'lucide-react';
import { toast } from 'sonner';
import { db } from '@/api/db';
import { fetchAllRecords } from '@/lib/fetchAll';
import { getBusinessDateKey } from '@/lib/dates';
import {
  BACKUP_ENTITIES,
  ENTITY_LABELS,
  SKIP_REASON_LABELS,
  parseBackupFile,
  summarizeBackup,
  importBackup,
} from '@/lib/backupImport';
import { loadBusinessSettings, saveBusinessSettings } from '@/lib/settings';

export default function Config() {
  const [businessName, setBusinessName] = useState(() => loadBusinessSettings().businessName);
  const [currency, setCurrency] = useState(() => loadBusinessSettings().currency);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [importSummary, setImportSummary] = useState(null);

  const handleExport = async () => {
    if (isExporting) return;
    setIsExporting(true);
    const loadingId = toast.loading('Generando respaldo...');
    try {
      const data = {};
      for (const entity of BACKUP_ENTITIES) {
        data[entity] = await fetchAllRecords(db.entities[entity]);
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `pos-free-backup-${getBusinessDateKey()}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.dismiss(loadingId);
      toast.success('Respaldo exportado');
    } catch (error) {
      console.error(error);
      toast.dismiss(loadingId);
      toast.error(`No se pudo generar el respaldo: ${error?.message || ''}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleImport = async (event) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file || isImporting) return;

    let data;
    try {
      data = parseBackupFile(await file.text());
    } catch (error) {
      toast.error(error.message, { duration: 10000 });
      return;
    }

    const counts = summarizeBackup(data);
    const lines = Object.entries(counts)
      .map(([entity, count]) => `• ${ENTITY_LABELS[entity] || entity}: ${count}`)
      .join('\n');
    if (!window.confirm(`Vas a importar el respaldo "${file.name}":\n\n${lines}\n\nSe omitirá lo que ya exista. ¿Deseas continuar?`)) {
      return;
    }

    setIsImporting(true);
    setImportSummary(null);
    const loadingId = toast.loading('Importando datos...');
    try {
      const result = await importBackup(data, db.entities);
      setImportSummary(result);
      toast.dismiss(loadingId);
      toast.success(
        `Importación terminada: ${result.totalCreated} nuevos, ${result.totalSkipped} omitidos por ya existir`,
        { duration: 10000 },
      );
    } catch (error) {
      console.error(error);
      toast.dismiss(loadingId);
      if (error?.partialResult) setImportSummary({ ...error.partialResult, incomplete: true });
      toast.error(`La importación se interrumpió: ${error?.message || ''}`, { duration: 12000 });
    } finally {
      setIsImporting(false);
    }
  };

  const handleResetDemo = () => {
    if (!window.confirm('Esto reemplaza los datos locales por los datos ficticios de ejemplo. ¿Continuar?')) return;
    db.resetLocalDatabase();
    toast.success('Datos de ejemplo restaurados. Recargando…');
    setTimeout(() => window.location.reload(), 500);
  };

  return (
    <div className="p-4 space-y-6 max-w-2xl mx-auto">
      <div>
        <h2 className="font-display text-2xl font-bold">Configuración</h2>
        <p className="text-sm text-muted-foreground mt-1">Ajusta tu punto de venta local</p>
      </div>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Store className="w-5 h-5 text-primary" />
          <h3 className="font-display font-bold">Negocio</h3>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <Label>Nombre del negocio</Label>
            <Input value={businessName} onChange={(e) => setBusinessName(e.target.value)} className="mt-1" />
          </div>
          <div>
            <Label>Moneda</Label>
            <Input value={currency} onChange={(e) => setCurrency(e.target.value)} className="mt-1" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          La comisión estimada de tarjeta se mantiene en <strong>3.5%</strong>. POS-Free no procesa pagos:
          solo registra el método elegido.
        </p>
        <Button
          className="bg-primary"
          onClick={() => {
            const saved = saveBusinessSettings({ businessName, currency, cardCommissionPercent: 3.5 });
            setBusinessName(saved.businessName);
            setCurrency(saved.currency);
            toast.success('Datos del negocio guardados en este dispositivo');
          }}
        >
          Guardar datos del negocio
        </Button>
      </Card>

      <Card className="p-5 space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Download className="w-5 h-5 text-primary" />
          <h3 className="font-display font-bold">Respaldos</h3>
        </div>
        <p className="text-sm text-muted-foreground">
          Los datos viven en el navegador de este dispositivo. Exporta respaldos con frecuencia y guárdalos
          en un lugar seguro; borrar los datos del navegador puede eliminar la información local.
        </p>
        <div className="grid sm:grid-cols-2 gap-3">
          <Button onClick={handleExport} variant="outline" className="w-full" disabled={isExporting || isImporting}>
            <Download className="w-4 h-4 mr-2" /> {isExporting ? 'Exportando...' : 'Exportar JSON'}
          </Button>
          <div>
            <input type="file" accept=".json" onChange={handleImport} id="import-file" className="hidden" />
            <Button
              variant="outline"
              className="w-full"
              disabled={isImporting || isExporting}
              onClick={() => document.getElementById('import-file').click()}
            >
              <Upload className="w-4 h-4 mr-2" /> {isImporting ? 'Importando...' : 'Importar JSON'}
            </Button>
          </div>
        </div>
        {importSummary && (
          <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm space-y-2">
            <p className="font-semibold">
              {importSummary.incomplete ? 'Importación incompleta: ' : 'Importación terminada: '}
              {importSummary.totalCreated} nuevos, {importSummary.totalSkipped} omitidos por ya existir
              {importSummary.totalInvalid > 0 && `, ${importSummary.totalInvalid} omitidos por datos incompletos`}
            </p>
            <ul className="text-xs text-muted-foreground space-y-0.5">
              {Object.keys(importSummary.created).map((entity) => (
                <li key={entity}>
                  {ENTITY_LABELS[entity] || entity}: {importSummary.created[entity]} nuevos,{' '}
                  {importSummary.skipped[entity] || 0} omitidos
                  {importSummary.invalid?.[entity] ? `, ${importSummary.invalid[entity]} con datos incompletos` : ''}
                  {Object.entries(importSummary.skippedReasons?.[entity] || {}).length > 0 && (
                    <span>
                      {' '}({Object.entries(importSummary.skippedReasons[entity])
                        .map(([reason, count]) => `${count} ${SKIP_REASON_LABELS[reason] || reason}`)
                        .join('; ')})
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <Card className="p-5 space-y-4 border-destructive/30">
        <div className="flex items-center gap-2 mb-2">
          <Database className="w-5 h-5 text-destructive" />
          <h3 className="font-display font-bold text-destructive">Datos locales</h3>
        </div>
        <p className="text-sm text-muted-foreground">
          Restaura el catálogo y las órdenes ficticias de ejemplo. Esta acción reemplaza los datos locales actuales.
        </p>
        <Button variant="destructive" onClick={handleResetDemo}>
          <Trash2 className="w-4 h-4 mr-2" /> Restaurar datos de ejemplo
        </Button>
      </Card>
    </div>
  );
}
