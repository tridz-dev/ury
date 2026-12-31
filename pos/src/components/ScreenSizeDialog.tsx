import { Monitor, Smartphone, ExternalLink } from 'lucide-react';
import { Button } from '@ury/ui';
import { t } from '../i18n';

const ScreenSizeDialog = () => {
  const handleSwitchToVersion1 = () => {
    // Get the current domain and open /urypos in a new tab
    const currentDomain = window.location.origin;
    window.open(`${currentDomain}/urypos`, '_blank');
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white text-card-foreground rounded-lg p-8 max-w-md w-full mx-4 shadow-xl">
        <div className="text-center">
          {/* Icon */}
          <div className="mx-auto flex items-center justify-center h-16 w-16 rounded-full bg-primary-tint mb-6">
            <div className="relative">
              <Monitor className="h-8 w-8 text-primary" />
              <Smartphone className="h-4 w-4 text-destructive absolute -top-1 -end-1" />
            </div>
          </div>
          
          {/* Title */}
          <h2 className="text-2xl font-bold text-foreground mb-4">
            {t('screen_size.title')}
          </h2>
          
          {/* Message */}
          <div className="text-muted-foreground mb-8 space-y-3">
            <p className="text-lg">
              {t('screen_size.designed_for')}
            </p>
            <p className="text-sm">
              {t('screen_size.mobile_note')}
            </p>
          </div>
          
          {/* Current Screen Info */}
          <div className="bg-muted rounded-lg p-4 mb-6">
            <p className="text-sm text-muted-foreground">
              <span className="font-semibold text-foreground">{t('screen_size.current_width', { px: window.innerWidth })}</span>
            </p>
            <p className="text-sm text-muted-foreground">
              <span className="font-semibold text-foreground">{t('screen_size.required')}</span>
            </p>
          </div>
          
          {/* Alternative Option */}
          <div className="bg-primary-tint rounded-lg p-4 mb-6">
            <p className="text-sm text-foreground mb-3">
              {t('screen_size.use_v1')}
            </p>
            <Button
              onClick={handleSwitchToVersion1}
              variant="accent"
              size="lg"
              className="w-full"
            >
              <ExternalLink className="w-4 h-4 me-2" />
              {t('screen_size.switch_v1')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ScreenSizeDialog; 