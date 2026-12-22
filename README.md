# Monitor OBD-II · Subaru Forester 2010 2.5 NA

Página web local que lee la ECU por un adaptador ELM327 Bluetooth y muestra:

- todos los datos en vivo que la ECU soporte (OBD-II genérico, modo 01);
- consumo instantáneo y promedio del trayecto (L/100 km y km/galón), comparado con la referencia EPA;
- un diagnóstico de por qué el consumo puede estar alto (ajustes de combustible, termostato, sensor A/F, ralentí, hábitos de manejo);
- códigos de falla confirmados, pendientes y permanentes, la luz Check Engine y los monitores de emisiones.

## Uso

1. Enchufa el adaptador en el puerto OBD (bajo el volante) y **enciende el motor**.
2. Empareja el adaptador:
   - **Bluetooth clásico** (la mayoría de ELM327 baratos): emparéjalo en Ajustes del Sistema → Bluetooth (PIN `1234` o `0000`) y usa **"Conectar: Bluetooth clásico / USB"**. En la lista elige el puerto con un nombre como `OBDII` o `V-LINK`.
   - **Bluetooth LE** (Vgate iCar Pro BLE, OBDLink CX y similares): **no** lo emparejes en Ajustes. Usa **"Conectar: Bluetooth LE"**.
   - Si con un modo no aparece el adaptador, prueba el otro.
3. Levanta la página y ábrela en **Chrome o Edge** (Safari y Firefox no tienen Web Serial ni Web Bluetooth):

   ```sh
   cd ~/Personal/subaru-obd && python3 -m http.server 8731
   # abrir http://localhost:8731
   ```

4. Para probar sin el auto, usa **"Demo (auto simulado)"**: simula un termostato pegado (P0128) y una mezcla algo rica.

"Grabar registro" descarga un CSV con todas las lecturas para analizarlas después.

## Cómo se calcula el consumo

El Forester 2010 no informa el consumo directamente (PID 5E), así que se estima a partir del aire que entra al motor:

`L/h = MAF(g/s) ÷ (14,7 × lambda comandada) × (1 + ajustes STFT+LTFT) × 3600 ÷ 745 g/L`

Durante el corte de inyección en desaceleración se cuenta como 0. Es una estimación: compárala con un llenado de tanque completo para calibrarla.

## Límites

- Solo OBD-II genérico. Los datos propios de Subaru (protocolo SSM: temperatura de la transmisión, corrección por detonación, fallos de encendido por cilindro) requieren herramientas como FreeSSM o RomRaider.
- "Borrar códigos" también reinicia los monitores de emisiones. No lo uses antes de una revisión técnica.

## Tests

```sh
node test.mjs
```
