pose-preset-standing = Em pé
pose-preset-t-pose = Pose em T
pose-preset-walking = Caminhando
pose-preset-seated = Sentado
pose-invalid = Os dados da pose são inválidos. Verifique os valores das articulações, as dimensões da tela (1–2048 pixels por lado) e o tamanho do JSON (no máximo 1 MiB). A cena deve conter de 1 a 4 pessoas.
pose-unsupported = Não é possível converter esta pose. Use OpenPose 1.3 COCO-18 apenas com pontos 2D do corpo e das mãos, ou um esqueleto humanoide VRM 1.0 com translação, rotação e escala uniforme. A exportação para VRM exige uma única pessoa com pelve, cabeça e membros completos.
    Para exportar para OpenPose, cada pessoa deve ter pelo menos uma articulação corporal visível do conjunto COCO-18.
pose-missing = Esta pose predefinida não existe. Escolha um identificador na lista de poses.
pose-render-failed = Não foi possível renderizar a prévia da pose. Tente novamente.
pose-busy = Outra prévia de pose está sendo renderizada. Tente novamente em instantes.
pose-keypoint-scale-unsupported = Para OpenPose, use keypoint_scale 0, 1 ou 2 para pixels, 3 para coordenadas de 0 a 1 ou 4 para coordenadas de −1 a 1. Omita esse parâmetro para VRM.
pose-finger-chain-unsupported = A exportação para VRM exige uma cadeia contínua de articulações dos dedos a partir do pulso. Adicione as articulações ausentes ou remova as articulações visíveis após a interrupção.
