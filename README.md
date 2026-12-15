# POS-Free

Punto de venta abierto y **local-first** para pequeños negocios de comida. Funciona en el navegador, sin cuentas, sin servidor y sin servicios externos: los datos se guardan en el dispositivo con `localStorage`.

POS-Free nació de la experiencia de construir un POS para un negocio familiar y de ver lo caro que puede salir un SaaS para un negocio pequeño. La idea es que exista una alternativa abierta, sencilla de probar y adaptable.

## Qué incluye

- Nueva venta táctil con productos, extras, notas y métodos de pago registrados manualmente.
- Tablero de órdenes/comandas con estados: pendiente, preparando, lista, entregada y cancelada.
- Productos y segmentos/categorías.
- Ingredientes, recipientes, recetas e inventario por receta.
- Conteo de inventario por peso y ajustes de stock.
- Corte de caja con efectivo, tarjeta, transferencia, cortesías, gastos y comparativa de arqueo.
- Reportes del día y exportación a Excel.
- Respaldo e importación JSON desde Configuración.
- Datos ficticios de ejemplo para probar sin capturar un catálogo real.

## Arranque local

Requiere Node.js 20 o superior.

```bash
npm install
npm run dev
```

Abre la URL que muestre Vite, normalmente `http://localhost:5173`.

Para generar la versión de producción estática:

```bash
npm run build
npm run preview
```

No necesitas variables de entorno, cuentas ni claves.

## Datos y respaldos

La primera vez se siembra un catálogo ficticio: sándwich, ensalada, sopa, agua fresca y café, con ingredientes, recetas y dos órdenes de ejemplo.

Los datos viven en el navegador/dispositivo donde se usa la app. Esto tiene ventajas —funciona sin internet y no depende de un SaaS—, pero también límites importantes:

- No hay sincronización automática entre tablet, caja y cocina.
- Si se borran los datos del navegador, se puede perder la información local.
- Exporta respaldos JSON con frecuencia desde **Configuración → Respaldos** y guárdalos fuera del dispositivo.
- Antes de usarlo en un negocio real, prueba el flujo completo y conserva respaldos.

En Configuración también puedes restaurar los datos ficticios de ejemplo.

## Límites actuales

- No procesa pagos con tarjeta ni transferencias; solo registra el método elegido y estima una comisión de tarjeta fija de 3.5%.
- No emite facturas fiscales ni cumple por sí solo obligaciones tributarias.
- No tiene usuarios, contraseñas ni permisos por operador.
- No tiene sincronización multi-dispositivo ni respaldo automático en la nube.
- La impresión depende del navegador y de la impresora configurada en el dispositivo.

Cada negocio es responsable de validar precios, impuestos, respaldos, seguridad del dispositivo y cumplimiento legal antes de operar.

## Desarrollo

```bash
npm run lint
npm test
npm run build
```

Estructura principal:

```text
src/pages/          Pantallas: venta, órdenes, inventario, productos, recetas, corte, reportes y configuración
src/components/     Componentes de venta, cocina/caja, layout y UI
src/api/entities.js Base de datos local con datos de ejemplo
src/api/db.js       Fachada de entidades usada por las pantallas
src/lib/            Inventario, dinero, fechas, respaldos, Excel y utilidades
scripts/            Pruebas locales sin red
```

## Contribuir

Las contribuciones son bienvenidas. Antes de abrir un cambio:

1. Explica el problema que resuelve para un negocio pequeño.
2. Mantén el enfoque local-first y sin cuentas obligatorias.
3. No incluyas datos reales, marcas de negocios, credenciales ni servicios externos obligatorios.
4. Ejecuta `npm test`, `npm run lint` y `npm run build`.

## Licencia

MIT. Consulta [LICENSE](LICENSE).

Los componentes de interfaz están basados en patrones de shadcn/ui y Radix UI; los iconos son de Lucide. Revisa las licencias de las dependencias en `package.json` antes de redistribuir una versión modificada.
