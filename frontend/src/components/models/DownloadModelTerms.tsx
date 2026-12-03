import { ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ModelTerms } from "../../lib/families";
import "./families.css";
import "./models.css";

export function DownloadModelTerms({ models }: { models: ModelTerms[] }) {
  const { t } = useTranslation();
  return (
    <ul className="fm-consent-terms">
      {models.map(({ id, name, licence, access, original_access }) => (
        <li key={id}>
          <strong>{name}</strong>
          <div className="md-quiet">
            {licence.url
              ? <a className="md-link" href={licence.url} target="_blank" rel="noopener noreferrer">
                  {licence.name ?? t("models.families.licenceOpen")} <ExternalLink size={12} />
                </a>
              : licence.name ?? t("models.families.licenceUnknown")}
            <div>{t(access === "on_request" ? "models.families.onRequest" : "models.families.open")}</div>
            {original_access && original_access !== access && (
              <div>{t(original_access === "on_request" ? "models.families.originalOnRequest" : "models.families.originalOpen")}</div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
