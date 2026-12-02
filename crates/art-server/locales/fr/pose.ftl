pose-preset-standing = Debout
pose-preset-t-pose = Pose en T
pose-preset-walking = En marche
pose-preset-seated = Assis
pose-invalid = Les données de la pose sont invalides. Vérifiez les valeurs des articulations, les dimensions du canevas (1 à 2048 pixels par côté) et la taille du JSON (1 Mio au maximum). La scène doit contenir entre 1 et 4 personnes.
pose-unsupported = Impossible de convertir cette pose. Utilisez OpenPose 1.3 COCO-18 avec uniquement les points 2D du corps et des mains, ou un squelette humanoïde VRM 1.0 avec translation, rotation et échelle uniforme. L’export VRM exige une seule personne avec un bassin, une tête et des membres complets.
    Pour exporter vers OpenPose, chaque personne doit avoir au moins une articulation corporelle visible du jeu COCO-18.
pose-missing = Cette pose prédéfinie n’existe pas. Choisissez un identifiant dans la liste des poses.
pose-render-failed = Impossible de générer l’aperçu de la pose. Réessayez.
pose-busy = Un autre aperçu de pose est en cours de rendu. Réessayez dans un instant.
pose-keypoint-scale-unsupported = Pour OpenPose, utilisez keypoint_scale 0, 1 ou 2 pour des pixels, 3 pour des coordonnées de 0 à 1 ou 4 pour des coordonnées de −1 à 1. Omettez ce paramètre pour VRM.
pose-finger-chain-unsupported = L’export VRM exige que les articulations des doigts forment une chaîne continue depuis le poignet. Ajoutez les articulations manquantes ou retirez les articulations visibles après l’interruption.
