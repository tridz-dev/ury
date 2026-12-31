import { ArrowRightLeft, Ban, Printer, Receipt, Split, UserRound } from 'lucide-react'
import { t } from '../i18n'
import { ActionMenu, type ActionMenuItem } from './ActionMenu'

/**
 * What else can be done with an open order. An action the captain may not do is not listed;
 * Split is listed but off when this bill cannot be split.
 */
interface CaptainActionsMenuProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  showReprintKot?: boolean
  onReprintKot?: () => void
  isReprintingKot?: boolean
  showTransferTable?: boolean
  onTransferTable?: () => void
  showTransferCaptain?: boolean
  onTransferCaptain?: () => void
  transferDisabled?: boolean
  showPrintBill?: boolean
  onPrintBill?: () => void
  isPrintingBill?: boolean
  showCancel?: boolean
  onCancel?: () => void
  cancelDisabled?: boolean
  showSplit?: boolean
  onSplit?: () => void
  splitDisabled?: boolean
}

export default function CaptainActionsMenu(props: CaptainActionsMenuProps) {
  const items: Array<ActionMenuItem | false | undefined> = [
    props.showPrintBill && {
      key: 'print',
      label: t('serve.print_bill'),
      icon: Receipt,
      onSelect: () => props.onPrintBill?.(),
      busy: props.isPrintingBill,
    },
    props.showReprintKot && {
      key: 'kot',
      label: t('serve.reprint_kot'),
      icon: Printer,
      onSelect: () => props.onReprintKot?.(),
      busy: props.isReprintingKot,
    },
    props.showTransferTable && {
      key: 'table',
      label: t('serve.transfer_table'),
      icon: ArrowRightLeft,
      disabled: props.transferDisabled,
      onSelect: () => props.onTransferTable?.(),
    },
    props.showTransferCaptain && {
      key: 'captain',
      label: t('serve.transfer_captain'),
      icon: UserRound,
      disabled: props.transferDisabled,
      onSelect: () => props.onTransferCaptain?.(),
    },
    props.showSplit && {
      key: 'split',
      label: t('serve.split'),
      icon: Split,
      onSelect: () => props.onSplit?.(),
      disabled: props.splitDisabled,
    },
    props.showCancel && {
      key: 'cancel',
      label: t('serve.cancel_order'),
      icon: Ban,
      onSelect: () => props.onCancel?.(),
      disabled: props.cancelDisabled,
      danger: true,
    },
  ]

  return (
    <ActionMenu
      label={t('common.more')}
      items={items.filter((item): item is ActionMenuItem => Boolean(item))}
      open={props.isOpen}
      onOpenChange={props.onOpenChange}
    />
  )
}
