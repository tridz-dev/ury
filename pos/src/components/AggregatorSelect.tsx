import { useEffect, useState } from 'react';
import { usePOSStore } from '../store/pos-store';
import { Select, SelectItem } from '@ury/ui';
import { getAggregators, type Aggregator } from '../lib/aggregator-api';
import ClearCartDialog from './common/ClearCartDialog';

interface AggregatorSelectProps {
  disabled?: boolean;
}

export function AggregatorSelect({ disabled }: AggregatorSelectProps) {
  const { selectedAggregator, setSelectedAggregator, fetchAggregatorMenu, activeOrders, clearOrder, isUpdatingOrder } =
    usePOSStore();
  // Waiting for "yes, clear the cart".
  const [pending, setPending] = useState<string | null>(null);
  const itemCount = Math.round((activeOrders ?? []).reduce((sum, line) => sum + line.quantity, 0) * 1000) / 1000;
  const [aggregators, setAggregators] = useState<Aggregator[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const fetchAggregatorsList = async () => {
      setLoading(true);
      try {
        const data = await getAggregators();
        setAggregators(data);
      } catch (error) {
        console.error('Failed to fetch aggregators:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchAggregatorsList();
  }, []);

  const handleAggregatorChange = async (value: string) => {
    // A new order's lines carry the prices of the menu they came from. A saved order keeps its lines.
    if (value !== selectedAggregator?.customer && !isUpdatingOrder && itemCount > 0) {
      setPending(value);
      return;
    }
    await choose(value);
  };

  const choose = async (value: string) => {
    const aggregator = aggregators.find(a => a.customer === value);
    setSelectedAggregator(aggregator || null);
    
    if (aggregator) {
      await fetchAggregatorMenu(aggregator.customer);
    }
  };

  return (
    <div>
      <Select
        value={selectedAggregator?.customer || ''}
        onValueChange={handleAggregatorChange}
        disabled={disabled || loading}
        size="lg"
        placeholder={loading ? 'Loading aggregators...' : 'Select an aggregator'}
      >
        {aggregators.map((aggregator) => (
          <SelectItem 
            key={aggregator.customer} 
            value={aggregator.customer}
            className="capitalize"
          >
            {aggregator.customer}
          </SelectItem>
        ))}
      </Select>
      <ClearCartDialog
        to={pending}
        count={itemCount}
        onKeep={() => setPending(null)}
        onConfirm={() => {
          clearOrder();
          if (pending) void choose(pending);
          setPending(null);
        }}
      />
    </div>
  );
} 