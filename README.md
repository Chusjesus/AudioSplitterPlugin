# Audio Splitter

Panel para Adobe Premiere Pro que separa y limpia audio con IA, todo en tu PC.
Layon Studio · VibeCoded by Chus – with Claude Opus 5.5

## Instalar (para compartir)
En `installer/` está todo para instalarlo en otra PC con Windows:
`Instalar Audio Splitter.cmd` copia el panel, activa los paneles propios en Premiere
(PlayerDebugMode) y, si no encuentra los archivos junto a él, descarga la última versión de este repositorio.
`LEEME.txt` trae los pasos para quien lo recibe, y `Desinstalar Audio Splitter.cmd` lo quita.

## Configuración
La primera vez el panel pregunta dónde guardar los audios, cómo nombrarlos
(nombre fijo + número, nombre del clip, o un formato propio con {clip} {tipo} {n} {proyecto} {secuencia} {fecha} {prefijo})
y qué hacer al terminar. El engrane vuelve a abrir estas preguntas.
En Opciones avanzadas: usar solo el procesador y Modo TubeScience.

## Velocidad y tono (pestaña)
Acelerar un clip sube el tono de la voz. Para compensar, el Pitch Shifter se pone en ratio = 1 / velocidad
(Premiere guarda "Transpose Ratio" normalizado como (ratio − 0.5) / 1.5).
- Corregir tono: lee la velocidad de cada clip (getSpeed) y agrega o ajusta el Pitch Shifter.
- Acelerar %: cambia la velocidad (QE setSpeed, no documentado; se verifica después) y corrige.
- Por duración: calcula la velocidad para que el clip dure lo indicado y corrige.
Rango del Pitch Shifter: 50–200 %. Sin ripple.

## Mezcla (pestaña)
Nivela cada clip al pico de su regla: Voz −4, Música −10 (+ EQ "Music"), Efectos −14, Transiciones −11, Ambiente −18 dB.
- Tipo: etiqueta de Essential Sound leída del .prproj guardado (ESP.Tag en el AudioClipTrackItem; el panel guarda antes),
  si no hay, por nombre, pista o duración. Transiciones = efectos con nombre de transición o cortos sobre un corte.
- Mide el tramo usado con ffmpeg (pico y LUFS). Toma en cuenta la ganancia de G (<Gain> del AudioClip).
- Ajusta Volume > Level (dB = 20·log10(v) + 15, máximo +6). Con keyframes, mueve todos por igual.
- Aprender: guarda el pico final por tipo de cada secuencia (reemplaza la misma secuencia, no duplica) y mezcla
  tus reglas con la mediana aprendida: objetivo = (regla·6 + mediana·n) / (6 + n).

## Tarjeta de video
- NVIDIA: usa CUDA. Elige cu128, cu126 o cu118 según el modelo y el driver (GTX 9xx/10xx usan cu126).
- AMD, Intel o NVIDIA muy antigua: usa el procesador (más lento).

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
