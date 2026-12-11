# Modelos 3D reales de los trabajadores (opcional)

Si esta carpeta no tiene `modelos.json`, el Almacén 3D dibuja a cada persona con el modelo
procedural (`src/features/almacen_3d/trabajador3d.js`), con su uniforme y sexo.

Para usar modelos realistas (.glb con esqueleto, texturas PBR y animación):

1. Copia aquí los archivos `.glb` (de preferencia con Draco/meshopt desactivado, < 5 MB cada uno).
2. Crea `modelos.json` indicando qué archivo usa cada uniforme y sexo:

```json
{
  "operario-hombre": "operario-hombre.glb",
  "operario-mujer": "operario-mujer.glb",
  "admin-mujer": "admin-mujer.glb",
  "supervisor-hombre": "supervisor-hombre.glb",
  "superadmin-hombre": "superadmin-hombre.glb"
}
```

   También vale solo el uniforme (`"supervisor": "supervisor.glb"`) para ambos sexos.
   Lo que no esté en la lista sigue usando el modelo procedural.

Requisitos del .glb:

- De pie, mirando hacia +Z (de frente), con los pies en el suelo. Se escala solo a 1,75 m.
- Animación llamada `Idle` (respiración / postura natural). Si no existe, se usa la primera.
- Uniformes: polo rojo + pantalón negro con reflectivo (operario), polo plomo + jean (admin),
  chaleco azul marino sobre polera blanca + jean (supervisor), polo blanco + jean (superadmin),
  casco blanco y botas de seguridad.

Se precargan al abrir el 3D y quedan en caché; cada persona tiene sus propios materiales, así el
resaltado al pasar el mouse no pinta a los demás.
