import React from 'react';
import { Card } from '@/components/ui/card';
import { Zap } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ceilPeso } from '@/lib/money';
import { formatCategoryLabel, getCategoryStyle } from '@/lib/categories';

export default function ProductGrid({ products, onAdd, onQuickAdd }) {
  const grouped = products.reduce((acc, p) => {
    const cat = (p.category || '').trim() || 'sin_segmento';
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(p);
    return acc;
  }, {});

  const ordered = Object.entries(grouped).sort(([a], [b]) =>
    formatCategoryLabel(a).localeCompare(formatCategoryLabel(b), 'es')
  );

  return (
    <div className="space-y-6">
      {ordered.map(([category, items]) => (
        <div key={category}>
          <h3 className="font-display font-semibold text-sm text-muted-foreground uppercase tracking-wider mb-3">
            {formatCategoryLabel(category)}
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {items.map((product) => (
              <Card
                key={product.id}
                className={cn(
                  'relative p-4 cursor-pointer border-2 transition-all duration-200 hover:shadow-lg hover:scale-[1.02] active:scale-[0.98] select-none',
                  getCategoryStyle(product.category)
                )}
                onClick={() => onAdd(product)}
              >
                <div className="flex flex-col h-full min-h-[80px] justify-between">
                  <div>
                    <p className="font-display font-semibold text-sm leading-tight text-foreground">
                      {product.name}
                    </p>
                    {product.description && (
                      <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
                        {product.description}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center justify-between mt-3">
                    <span className="font-display font-bold text-lg text-primary">
                      ${ceilPeso(product.price)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickAdd(product);
                      }}
                      className="w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90 transition-colors"
                    >
                      <Zap className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
