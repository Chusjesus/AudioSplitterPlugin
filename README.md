# Audio Splitter

Panel para Adobe Premiere Pro que separa y limpia audio con IA, todo en tu PC.
Layon Studio · VibeCoded by Chus – with Claude Opus 5.5

## Qué hace
- Voz + Música, Video completo (voz, música y efectos, ruido, eco), 4 y 6 instrumentos, y Solo limpiar voz.
- Lee los clips seleccionados en la timeline, separa solo el tramo usado y regresa los stems alineados en pistas nuevas.
- Motor: Python + audio-separator (modelos RoFormer y Demucs), instalado en %LOCALAPPDATA%\Programs\AudioSplitter.

## Archivos
- `index.html`, `css/`, `js/`: interfaz del panel (CEP).
- `jsx/host.jsx`: lectura de la selección e importación en Premiere.
- `engine/splitter.py`: motor de separación.
- `update.json`: de qué repositorio de GitHub se bajan las actualizaciones.

## Cómo se actualiza
El panel revisa `version.json` en la rama `main` de este repositorio (cada 6 horas, o con "Buscar actualizaciones").
Si el número es mayor que el instalado, ofrece actualizar: descarga el código de `main` y reemplaza sus archivos.
Si el repositorio es privado, el panel necesita un token de GitHub de solo lectura, guardado en
Opciones avanzadas → Actualizaciones (se guarda solo en la PC, nunca en el repositorio).

## Publicar una versión nueva
1. Sube el número en `CSXS/manifest.xml` (ExtensionBundleVersion y Extension Version) y en `version.json`.
2. Escribe qué cambió en `notes` de `version.json`.
3. Sube todo a `main`. Listo: los paneles instalados lo ven en su siguiente revisión.
