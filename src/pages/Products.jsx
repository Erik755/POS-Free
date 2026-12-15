import React, { useMemo, useState } from 'react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import { db } from '@/api/db';
import { fetchAllRecords } from '@/lib/fetchAll';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Plus, ShoppingBag, GripVertical, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ceilPeso } from '@/lib/money';
import { cn } from '@/lib/utils';
import {
  collectCategoryIds,
  formatCategoryLabel,
  getCategoryStyle,
  normalizeCategoryId,
  NEW_CATEGORY_VALUE,
} from '@/lib/categories';

const emptyProduct = {
  name: '',
  price: '',
  category: '',
  description: '',
  sort_order: 0,
  is_active: true,
};

export default function Products() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyProduct);
  const [newCategoryInput, setNewCategoryInput] = useState('');
  /** Segmentos creados en UI aún sin productos (zonas de drop vacías). */
  const [extraSegments, setExtraSegments] = useState([]);
  const [showNewSegment, setShowNewSegment] = useState(false);
  const [newSegmentName, setNewSegmentName] = useState('');
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [dragging, setDragging] = useState(false);
  /** Producto pendiente de borrado definitivo (confirmación). */
  const [deleteTarget, setDeleteTarget] = useState(null);
  /** Segmento pendiente de borrado (confirmación / reasignación). */
  const [deleteSegmentTarget, setDeleteSegmentTarget] = useState(null);
  const [reassignTo, setReassignTo] = useState('');
  const [deletingSegment, setDeletingSegment] = useState(false);

  const { data: products = [], isLoading } = useQuery({
    queryKey: ['products'],
    queryFn: () => fetchAllRecords(db.entities.Product, { sort: 'sort_order' }),
  });

  const segmentIds = useMemo(
    () => collectCategoryIds(products, extraSegments),
    [products, extraSegments]
  );

  const grouped = useMemo(() => {
    const map = {};
    for (const id of segmentIds) map[id] = [];
    for (const p of products) {
      const cat = (p.category || '').trim() || 'sin_segmento';
      if (!map[cat]) map[cat] = [];
      map[cat].push(p);
    }
    return map;
  }, [products, segmentIds]);

  const defaultCategory = segmentIds[0] || 'clasicas';

  const createMutation = useMutation({
    mutationFn: (data) => db.entities.Product.create(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      toast.success('Producto creado');
    },
    onError: (err) => toast.error(err?.message || 'No se pudo crear el producto'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }) => db.entities.Product.update(id, data),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      if (!vars?.silent) toast.success(vars?.successMessage || 'Producto actualizado');
    },
    onError: (err) => toast.error(err?.message || 'No se pudo actualizar'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (product) => {
      // Sin FK formal: las órdenes guardan ítems en JSONB (snapshot).
      // Borramos recetas asociadas y luego el producto.
      await db.entities.Recipe.deleteMany({ product_id: product.id });
      await db.entities.Product.delete(product.id);
      return product;
    },
    onSuccess: (product) => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['recipes'] });
      toast.success(`"${product.name}" borrado`);
      setDeleteTarget(null);
      setShowForm(false);
      setEditing(null);
    },
    onError: (err) => {
      const msg = err?.message || '';
      if (/foreign key|violates foreign key|still referenced/i.test(msg)) {
        toast.error('No se puede borrar porque hay ventas vinculadas. Desactívalo en su lugar.');
      } else {
        toast.error(msg || 'No se pudo borrar el producto');
      }
    },
  });

  const openNew = () => {
    setForm({ ...emptyProduct, category: defaultCategory });
    setNewCategoryInput('');
    setEditing(null);
    setShowForm(true);
  };

  const openEdit = (product) => {
    setForm({
      name: product.name || '',
      price: product.price ?? '',
      category: product.category || defaultCategory,
      description: product.description || '',
      sort_order: product.sort_order ?? 0,
      is_active: product.is_active !== false,
    });
    setNewCategoryInput('');
    setEditing(product);
    setShowForm(true);
  };

  const resolveFormCategory = () => {
    if (form.category === NEW_CATEGORY_VALUE) {
      const id = normalizeCategoryId(newCategoryInput);
      if (!id) return null;
      return id;
    }
    return (form.category || '').trim() || defaultCategory;
  };

  const handleSave = async () => {
    if (!form.name?.trim()) {
      toast.error('El nombre es obligatorio');
      return;
    }
    const price = ceilPeso(form.price);
    if (!price) {
      toast.error('El precio debe ser mayor a 0');
      return;
    }
    const category = resolveFormCategory();
    if (!category) {
      toast.error('Escribe el nombre del nuevo segmento');
      return;
    }
    if (form.category === NEW_CATEGORY_VALUE) {
      setExtraSegments((prev) => (prev.includes(category) ? prev : [...prev, category]));
    }
    const data = {
      name: form.name.trim(),
      price,
      category,
      description: (form.description || '').trim(),
      sort_order: parseInt(form.sort_order, 10) || 0,
      is_active: form.is_active !== false,
    };
    if (editing) await updateMutation.mutateAsync({ id: editing.id, data });
    else await createMutation.mutateAsync(data);
    setShowForm(false);
  };

  const handleToggleActive = async (product, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    const next = !(product.is_active !== false);
    await updateMutation.mutateAsync({
      id: product.id,
      data: { is_active: next },
      successMessage: next ? 'Producto activado' : 'Producto desactivado',
    });
  };

  const askDelete = (product, e) => {
    e?.stopPropagation?.();
    e?.preventDefault?.();
    // Cerrar formulario de edición para no apilar dos diálogos
    setShowForm(false);
    setDeleteTarget(product);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    await deleteMutation.mutateAsync(deleteTarget);
  };

  const addSegment = () => {
    const id = normalizeCategoryId(newSegmentName);
    if (!id) {
      toast.error('Escribe un nombre para el segmento');
      return;
    }
    if (segmentIds.includes(id) || extraSegments.includes(id)) {
      toast.error('Ese segmento ya existe');
      return;
    }
    setExtraSegments((prev) => [...prev, id]);
    setNewSegmentName('');
    setShowNewSegment(false);
    toast.success(`Segmento "${formatCategoryLabel(id)}" listo: arrastra productos aquí`);
  };

  const openRename = (segmentId, e) => {
    e?.stopPropagation?.();
    setRenameTarget(segmentId);
    setRenameValue(formatCategoryLabel(segmentId));
  };

  const applyRename = async () => {
    const from = renameTarget;
    const to = normalizeCategoryId(renameValue);
    if (!from || !to) {
      toast.error('Escribe un nombre válido');
      return;
    }
    if (to === from) {
      setRenameTarget(null);
      return;
    }
    if (segmentIds.includes(to) && to !== from) {
      toast.error('Ya existe un segmento con ese nombre');
      return;
    }
    const toMove = products.filter((p) => (p.category || '').trim() === from);
    try {
      await Promise.all(
        toMove.map((p) => db.entities.Product.update(p.id, { category: to }))
      );
      setExtraSegments((prev) => {
        const next = prev.filter((id) => id !== from);
        if (!next.includes(to)) next.push(to);
        return next;
      });
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      toast.success(`Segmento renombrado a "${formatCategoryLabel(to)}"`);
      setRenameTarget(null);
    } catch (err) {
      toast.error(err?.message || 'No se pudo renombrar');
    }
  };

  const openDeleteSegment = (segmentId, e) => {
    e?.stopPropagation?.();
    if (segmentId === 'sin_segmento') return;
    const other = segmentIds.filter((id) => id !== segmentId && id !== 'sin_segmento');
    setReassignTo(other[0] || '');
    setDeleteSegmentTarget(segmentId);
  };

  const applyDeleteSegment = async () => {
    const segmentId = deleteSegmentTarget;
    if (!segmentId) return;
    const items = products.filter((p) => (p.category || '').trim() === segmentId);
    setDeletingSegment(true);
    try {
      if (items.length > 0) {
        const dest = (reassignTo || '').trim();
        if (!dest || dest === segmentId) {
          toast.error(
            `Hay ${items.length} producto${items.length === 1 ? '' : 's'} en este segmento. Muévelos o bórralos primero, o elige otro segmento para reasignarlos.`
          );
          return;
        }
        await Promise.all(items.map((p) => db.entities.Product.update(p.id, { category: dest })));
        setExtraSegments((prev) => {
          const next = prev.filter((id) => id !== segmentId);
          return next.includes(dest) ? next : [...next, dest];
        });
        await queryClient.invalidateQueries({ queryKey: ['products'] });
        toast.success(
          `Segmento borrado. ${items.length} producto${items.length === 1 ? '' : 's'} movido${items.length === 1 ? '' : 's'} a "${formatCategoryLabel(dest)}"`
        );
      } else {
        // Vacío: solo dejar de mostrarlo en la UI (extraSegments / lista local)
        setExtraSegments((prev) => prev.filter((id) => id !== segmentId));
        toast.success(`Segmento "${formatCategoryLabel(segmentId)}" borrado`);
      }
      setDeleteSegmentTarget(null);
      setReassignTo('');
    } catch (err) {
      toast.error(err?.message || 'No se pudo borrar el segmento');
    } finally {
      setDeletingSegment(false);
    }
  };

  const onDragStart = () => setDragging(true);

  const onDragEnd = async (result) => {
    setDragging(false);
    const { destination, draggableId, source } = result;
    if (!destination) return;
    const destCat = destination.droppableId;
    const sourceCat = source.droppableId;
    if (destCat === sourceCat) return;

    const product = products.find((p) => p.id === draggableId);
    if (!product) return;

    queryClient.setQueryData(['products'], (old) =>
      (old || []).map((p) => (p.id === draggableId ? { ...p, category: destCat } : p))
    );

    try {
      await db.entities.Product.update(draggableId, { category: destCat });
      toast.success(`"${product.name}" → ${formatCategoryLabel(destCat)}`);
      // Si el origen quedó vacío y no está en extra, mantenerlo un rato no es necesario;
      // si era extra vacío y aún vacío, se puede dejar.
      setExtraSegments((prev) => {
        const stillHas = (products || [])
          .filter((p) => p.id !== draggableId)
          .some((p) => (p.category || '').trim() === sourceCat);
        let next = prev.includes(destCat) ? prev : [...prev, destCat];
        if (!stillHas && !prev.includes(sourceCat)) {
          // origen sin productos: no lo forzamos a quedarse
        }
        return next.filter((id, i, arr) => arr.indexOf(id) === i);
      });
      queryClient.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      toast.error(err?.message || 'No se pudo mover el producto');
    }
  };

  const displaySegmentIds = useMemo(() => {
    const ids = new Set(segmentIds);
    // Incluir "sin_segmento" solo si hay productos ahí
    if ((grouped.sin_segmento || []).length) ids.add('sin_segmento');
    return Array.from(ids).sort((a, b) =>
      formatCategoryLabel(a).localeCompare(formatCategoryLabel(b), 'es')
    );
  }, [segmentIds, grouped]);

  return (
    <div className="p-4 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold">Productos</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Arrastra un producto a otro segmento para cambiar su categoría. El precio solo se edita aquí.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => { setNewSegmentName(''); setShowNewSegment(true); }}>
            <FolderPlus className="w-4 h-4 mr-2" /> Nuevo segmento
          </Button>
          <Button onClick={openNew} className="bg-primary">
            <Plus className="w-4 h-4 mr-2" /> Nuevo producto
          </Button>
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Cargando productos…</p>
      ) : (
        <DragDropContext onDragStart={onDragStart} onDragEnd={onDragEnd}>
          <div className="space-y-6">
            {displaySegmentIds.length === 0 && (
              <Card className="p-6 text-center text-sm text-muted-foreground">
                No hay productos ni segmentos. Crea un segmento o un producto para empezar.
              </Card>
            )}
            {displaySegmentIds.map((segmentId) => {
              const items = grouped[segmentId] || [];
              return (
                <div key={segmentId}>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h3 className="font-display font-semibold text-sm text-muted-foreground uppercase tracking-wider">
                      {formatCategoryLabel(segmentId)}
                      <span className="ml-2 font-normal normal-case tracking-normal text-xs opacity-70">
                        ({items.length})
                      </span>
                    </h3>
                    {segmentId !== 'sin_segmento' && (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs"
                          onClick={(e) => openRename(segmentId, e)}
                        >
                          <Pencil className="w-3.5 h-3.5 mr-1" /> Renombrar
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs text-destructive hover:bg-destructive/10"
                          onClick={(e) => openDeleteSegment(segmentId, e)}
                        >
                          <Trash2 className="w-3.5 h-3.5 mr-1" /> Borrar segmento
                        </Button>
                      </div>
                    )}
                  </div>
                  <Droppable droppableId={segmentId}>
                    {(provided, snapshot) => (
                      <div
                        ref={provided.innerRef}
                        {...provided.droppableProps}
                        className={cn(
                          'flex flex-wrap gap-3 min-h-[96px] rounded-xl border-2 border-dashed p-3 transition-colors',
                          snapshot.isDraggingOver
                            ? 'border-primary bg-primary/5'
                            : 'border-transparent bg-muted/20',
                          items.length === 0 && !snapshot.isDraggingOver && 'border-muted-foreground/25'
                        )}
                      >
                        {items.length === 0 && !snapshot.isDraggingOver && (
                          <p className="col-span-full text-center text-xs text-muted-foreground py-6">
                            Suelta productos aquí
                          </p>
                        )}
                        {items.map((p, index) => {
                          const active = p.is_active !== false;
                          return (
                            <Draggable key={p.id} draggableId={p.id} index={index}>
                              {(dragProvided, dragSnapshot) => (
                                <Card
                                  ref={dragProvided.innerRef}
                                  {...dragProvided.draggableProps}
                                  className={cn(
                                    'p-4 border-2 transition-shadow w-full sm:w-[calc(50%-0.375rem)] lg:w-[calc(33.333%-0.5rem)]',
                                    getCategoryStyle(segmentId),
                                    !active && 'opacity-50',
                                    dragSnapshot.isDragging && 'shadow-lg ring-2 ring-primary/40 rotate-1',
                                    !dragging && 'cursor-pointer hover:shadow-md'
                                  )}
                                  onClick={() => {
                                    if (!dragSnapshot.isDragging) openEdit(p);
                                  }}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <button
                                        type="button"
                                        className="touch-none text-muted-foreground hover:text-foreground flex-shrink-0 cursor-grab active:cursor-grabbing"
                                        aria-label="Arrastrar"
                                        onClick={(e) => e.stopPropagation()}
                                        {...dragProvided.dragHandleProps}
                                      >
                                        <GripVertical className="w-4 h-4" />
                                      </button>
                                      <ShoppingBag className="w-4 h-4 text-primary flex-shrink-0" />
                                      <div className="min-w-0">
                                        <p className="font-medium text-sm truncate">{p.name}</p>
                                        <p className="text-xs text-muted-foreground">
                                          {formatCategoryLabel(segmentId)}
                                        </p>
                                      </div>
                                    </div>
                                    <Badge
                                      variant={active ? 'default' : 'secondary'}
                                      className="text-[10px] flex-shrink-0"
                                    >
                                      {active ? 'Activo' : 'Inactivo'}
                                    </Badge>
                                  </div>
                                  <div className="mt-3 flex items-center justify-between gap-2">
                                    <p className="font-display font-bold text-lg text-primary">
                                      ${ceilPeso(p.price)}
                                    </p>
                                    <div className="flex items-center gap-1.5 flex-shrink-0">
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-8 text-xs"
                                        onClick={(e) => handleToggleActive(p, e)}
                                      >
                                        {active ? 'Desactivar' : 'Activar'}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-8 text-xs text-destructive hover:bg-destructive/10 border-destructive/30"
                                        onClick={(e) => askDelete(p, e)}
                                        aria-label={`Borrar ${p.name}`}
                                      >
                                        <Trash2 className="w-3.5 h-3.5 mr-1" /> Borrar
                                      </Button>
                                    </div>
                                  </div>
                                </Card>
                              )}
                            </Draggable>
                          );
                        })}
                        {provided.placeholder}
                      </div>
                    )}
                  </Droppable>
                </div>
              );
            })}
          </div>
        </DragDropContext>
      )}

      {/* Formulario crear/editar producto */}
      {showForm && (
        <Dialog open onOpenChange={() => setShowForm(false)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-display">
                {editing ? 'Editar' : 'Nuevo'} producto
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Nombre</Label>
                <Input
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Precio ($)</Label>
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    value={form.price}
                    onChange={(e) => setForm((p) => ({ ...p, price: e.target.value }))}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label>Segmento</Label>
                  <Select
                    value={form.category || defaultCategory}
                    onValueChange={(v) => {
                      setForm((p) => ({ ...p, category: v }));
                      if (v !== NEW_CATEGORY_VALUE) setNewCategoryInput('');
                    }}
                  >
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Elegir segmento" />
                    </SelectTrigger>
                    <SelectContent>
                      {segmentIds.map((id) => (
                        <SelectItem key={id} value={id}>
                          {formatCategoryLabel(id)}
                        </SelectItem>
                      ))}
                      <SelectItem value={NEW_CATEGORY_VALUE}>+ Nuevo segmento…</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {form.category === NEW_CATEGORY_VALUE && (
                <div>
                  <Label>Nombre del nuevo segmento</Label>
                  <Input
                    value={newCategoryInput}
                    onChange={(e) => setNewCategoryInput(e.target.value)}
                    placeholder="Ej. bebidas, saladas…"
                    className="mt-1"
                    autoFocus
                  />
                </div>
              )}
              <div>
                <Label>Descripción (opcional)</Label>
                <Input
                  value={form.description}
                  onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                  className="mt-1"
                />
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={form.is_active}
                  onCheckedChange={(v) => setForm((p) => ({ ...p, is_active: v }))}
                />
                <Label>Activo (visible en Nueva Venta)</Label>
              </div>
            </div>
            <DialogFooter className="flex-col sm:flex-row gap-2 sm:justify-between sm:space-x-0">
              {editing ? (
                <Button
                  type="button"
                  variant="outline"
                  className="text-destructive hover:bg-destructive/10 border-destructive/30 sm:mr-auto"
                  onClick={(e) => askDelete(editing, e)}
                >
                  <Trash2 className="w-4 h-4 mr-2" /> Borrar
                </Button>
              ) : (
                <span className="hidden sm:block" />
              )}
              <div className="flex gap-2 w-full sm:w-auto justify-end">
                <Button variant="outline" onClick={() => setShowForm(false)}>
                  Cancelar
                </Button>
                <Button onClick={handleSave} className="bg-primary">
                  {editing ? 'Actualizar' : 'Crear'}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Crear segmento vacío */}
      <Dialog open={showNewSegment} onOpenChange={setShowNewSegment}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-display">Nuevo segmento</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Se creará un grupo vacío. Después arrastra productos hacia él.
          </p>
          <div>
            <Label>Nombre</Label>
            <Input
              value={newSegmentName}
              onChange={(e) => setNewSegmentName(e.target.value)}
              placeholder="Ej. bebidas"
              className="mt-1"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addSegment();
                }
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewSegment(false)}>
              Cancelar
            </Button>
            <Button onClick={addSegment} className="bg-primary">
              Crear segmento
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Renombrar segmento */}
      <Dialog open={!!renameTarget} onOpenChange={(open) => !open && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-display">Renombrar segmento</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Se actualizará la categoría de todos los productos en este segmento.
          </p>
          <div>
            <Label>Nuevo nombre</Label>
            <Input
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="mt-1"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyRename();
                }
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>
              Cancelar
            </Button>
            <Button onClick={applyRename} className="bg-primary">
              Guardar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Borrar segmento */}
      <Dialog
        open={!!deleteSegmentTarget}
        onOpenChange={(open) => {
          if (!open && !deletingSegment) {
            setDeleteSegmentTarget(null);
            setReassignTo('');
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-display text-destructive">Borrar segmento</DialogTitle>
          </DialogHeader>
          {(() => {
            const items = products.filter(
              (p) => (p.category || '').trim() === deleteSegmentTarget
            );
            const label = formatCategoryLabel(deleteSegmentTarget);
            const otherSegments = segmentIds.filter(
              (id) => id !== deleteSegmentTarget && id !== 'sin_segmento'
            );
            if (items.length === 0) {
              return (
                <>
                  <p className="text-sm text-muted-foreground">
                    ¿Borrar el segmento <span className="font-medium text-foreground">«{label}»</span>?
                    No tiene productos; solo se dejará de mostrar en la lista.
                  </p>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => setDeleteSegmentTarget(null)}
                      disabled={deletingSegment}
                    >
                      Cancelar
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={applyDeleteSegment}
                      disabled={deletingSegment}
                      className="bg-destructive hover:bg-destructive/90"
                    >
                      {deletingSegment ? 'Borrando…' : 'Sí, borrar segmento'}
                    </Button>
                  </DialogFooter>
                </>
              );
            }
            return (
              <>
                <p className="text-sm text-muted-foreground">
                  Hay <span className="font-medium text-foreground">{items.length}</span> producto
                  {items.length === 1 ? '' : 's'} en «{label}». Muévelos o bórralos primero, o
                  reasígnalos a otro segmento para poder borrarlo.
                </p>
                {otherSegments.length > 0 ? (
                  <div className="space-y-2">
                    <Label>Mover todos a</Label>
                    <Select value={reassignTo} onValueChange={setReassignTo}>
                      <SelectTrigger>
                        <SelectValue placeholder="Elegir segmento" />
                      </SelectTrigger>
                      <SelectContent>
                        {otherSegments.map((id) => (
                          <SelectItem key={id} value={id}>
                            {formatCategoryLabel(id)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
                    No hay otro segmento. Crea uno nuevo o mueve/borra los productos uno por uno.
                  </p>
                )}
                <DialogFooter className="flex-col sm:flex-row gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setDeleteSegmentTarget(null)}
                    disabled={deletingSegment}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={applyDeleteSegment}
                    disabled={deletingSegment || otherSegments.length === 0 || !reassignTo}
                    className="bg-destructive hover:bg-destructive/90"
                  >
                    {deletingSegment ? 'Moviendo…' : 'Mover todos y borrar segmento'}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Confirmar borrado definitivo */}
      <Dialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="font-display text-destructive">Borrar producto</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            ¿Borrar <span className="font-medium text-foreground">{deleteTarget?.name}</span>? No se puede deshacer.
          </p>
          <p className="text-xs text-muted-foreground">
            También se eliminará su receta (si tiene). Las ventas ya registradas se conservan con el nombre y precio del ticket.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteMutation.isPending}
            >
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              disabled={deleteMutation.isPending}
              className="bg-destructive hover:bg-destructive/90"
            >
              {deleteMutation.isPending ? 'Borrando…' : 'Sí, borrar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
