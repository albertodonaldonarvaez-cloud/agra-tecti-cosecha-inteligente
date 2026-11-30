/**
 * Las tres pantallas del invernadero —análisis, libreta y notas— comparten una
 * sola entrada en la barra de abajo. Esta es la navegación entre ellas.
 */
import { Link, useLocation } from "wouter";
import { BarChart3, BookOpen, ClipboardList } from "lucide-react";

const SECCIONES = [
  { ruta: "/greenhouse", nombre: "Análisis", Icono: BarChart3 },
  { ruta: "/greenhouse/notebook", nombre: "Libreta", Icono: BookOpen },
  { ruta: "/greenhouse/notes", nombre: "Notas", Icono: ClipboardList },
];

export function NavInvernadero() {
  const [ubicacion] = useLocation();
  return (
    <div className="flex gap-1 rounded-2xl border border-cyan-200/60 bg-white/50 p-1 backdrop-blur-sm">
      {SECCIONES.map(({ ruta, nombre, Icono }) => {
        const activa = ubicacion === ruta;
        return (
          <Link
            key={ruta}
            href={ruta}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium transition ${
              activa ? "bg-cyan-600 text-white shadow" : "text-cyan-800 hover:bg-cyan-50"
            }`}
          >
            <Icono className="h-4 w-4" />
            {nombre}
          </Link>
        );
      })}
    </div>
  );
}
