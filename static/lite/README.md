# WAIFU lite

Interfaz reducida de WaifuStudio pensada para cuatro tareas:

1. **Imagen** — texto a imagen (SDXL/Animagine), con negativo, tamaño, pasos, CFG, semilla, lote, LoRAs, preprompt e imagen de referencia (img2img).
2. **Video** — Wan 2.2 imagen→video y primer/último fotograma, con presets Rápido/Estándar/Calidad/Manual, formato, duración y semilla.
3. **Escalar** — imágenes ×2/×4 y videos ×2/×N con RealESRGAN, más interpolación de fps con RIFE. Admite subir un archivo o usar algo de la galería.
4. **Describir** — tags WD14, descripción VL o ambas, desde una imagen subida o de la galería.

## Cómo abrirla

Esta interfaz es la que se sirve por defecto:

```
http://127.0.0.1:8765/
```

La interfaz completa original sigue disponible en:

```
http://127.0.0.1:8765/classic
```

No necesita compilación ni backend propio: usa los mismos endpoints `/api/*` y
`/media/*` del servidor de WaifuStudio. Los archivos también se pueden abrir
directamente en `/static/lite/index.html`.

## Archivos

```
static/lite/index.html   estructura
static/lite/app.css      estilos + 4 temas (Neon Dusk, HUD, Washi, Phosphor)
static/lite/app.js       lógica (sin frameworks ni build)
```

Para actualizarla basta con reemplazar estos archivos y recargar con `Ctrl+F5`.

## Detalles

- Guarda en `localStorage` el último tab, el tema y los ajustes de cada formulario.
- La cola y el progreso salen de `/api/jobs`; los resultados se refrescan solos desde `/api/gallery`.
- Los botones de cada resultado permiten descargar, escalar, animar, describir o reusar los ajustes.
- El select **Calidad** de video usa los presets certificados del proyecto; **Manual** expone sampler, scheduler, pasos, shift y resolución.

## Nota sobre «Describir»

- El modo **Tags** (WD14) funciona rápido en CPU.
- El modo **Descripción/Todo** usa el servidor LLM local; en este pod corre en CPU con un timeout de 120 s, así que puede agotar el tiempo. Arrancando la app con `./start-linux.sh` se aplica `WAIFU_LLM_TIMEOUT=300`, que da más margen.
