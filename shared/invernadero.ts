/**
 * Las opciones de la ficha de un invernadero, con su nombre para mostrar.
 *
 * Se guardan como texto (no como enum de MySQL) para que agregar una opción
 * sea editar esta lista y nada más. Las usa la pantalla para los selectores y
 * el servidor para describírselas a la IA con palabras.
 */

export interface Opcion {
  valor: string;
  nombre: string;
}

export const TIPOS_DE_PLANTACION: Opcion[] = [
  { valor: "maceta", nombre: "Maceta" },
  { valor: "bolsa", nombre: "Bolsa con sustrato" },
  { valor: "suelo", nombre: "Suelo directo" },
  { valor: "hidroponia", nombre: "Hidroponía" },
  { valor: "otro", nombre: "Otro" },
];

export const ESTRUCTURAS: Opcion[] = [
  { valor: "plastico", nombre: "Invernadero de plástico" },
  { valor: "macrotunel", nombre: "Macrotúnel" },
  { valor: "casa_sombra", nombre: "Casa sombra / malla" },
  { valor: "vidrio", nombre: "Invernadero de vidrio" },
  { valor: "otro", nombre: "Otra" },
];

export const RIEGOS: Opcion[] = [
  { valor: "goteo", nombre: "Goteo" },
  { valor: "microaspersion", nombre: "Microaspersión" },
  { valor: "nebulizacion", nombre: "Nebulización" },
  { valor: "manual", nombre: "Manual" },
  { valor: "otro", nombre: "Otro" },
];

/** El nombre de una opción guardada; si ya no está en la lista, el valor tal cual */
export function nombreDeOpcion(lista: Opcion[], valor: string | null | undefined): string | null {
  if (!valor) return null;
  return lista.find((o) => o.valor === valor)?.nombre ?? valor;
}

export const METODOS_DE_ESTIMACION: Record<string, string> = {
  aforo: "conteo de frutos (aforo)",
  ciclo_anterior: "comparación con el ciclo anterior",
  meta: "meta de kilos por planta",
  ritmo: "ritmo de las últimas semanas",
};
