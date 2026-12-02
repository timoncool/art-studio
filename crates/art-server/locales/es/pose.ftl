pose-preset-standing = De pie
pose-preset-t-pose = Pose en T
pose-preset-walking = Caminando
pose-preset-seated = Sentado
pose-invalid = Los datos de la pose no son válidos. Comprueba los valores de las articulaciones, el tamaño del lienzo (1–2048 píxeles por lado) y el tamaño del JSON (1 MiB como máximo). La escena debe contener entre 1 y 4 personas.
pose-unsupported = No se puede convertir esta pose. Usa OpenPose 1.3 COCO-18 solo con puntos 2D del cuerpo y las manos, o un esqueleto humanoide VRM 1.0 con traslación, rotación y escala uniforme. Para exportar a VRM se necesita una sola persona con pelvis, cabeza y extremidades completas.
    Para exportar a OpenPose, cada persona debe tener al menos una articulación corporal visible de COCO-18.
pose-missing = No existe este ajuste de pose. Elige un identificador de la lista de poses predefinidas.
pose-render-failed = No se pudo generar la vista previa de la pose. Inténtalo de nuevo.
pose-busy = Se está generando otra vista previa de pose. Inténtalo de nuevo en unos momentos.
pose-keypoint-scale-unsupported = Para OpenPose, usa keypoint_scale 0, 1 o 2 para píxeles, 3 para coordenadas de 0 a 1 o 4 para coordenadas de −1 a 1. Omite este parámetro para VRM.
pose-finger-chain-unsupported = La exportación a VRM requiere que las articulaciones de los dedos formen una cadena continua desde la muñeca. Añade las que falten o elimina las visibles después del hueco.
