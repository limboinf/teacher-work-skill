import { ContentSection } from '../components/content-section'
import { AppearanceForm } from './appearance-form'

export function SettingsAppearance() {
  return (
    <ContentSection title='外观' desc='自定义界面字体与明暗主题。'>
      <AppearanceForm />
    </ContentSection>
  )
}
